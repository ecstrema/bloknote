import { existsSync } from "fs";
import { mkdir, readFile, rename, writeFile } from "fs/promises";
import { gunzipSync } from "node:zlib";
import { dirname } from "path";
import { USER_AGENT } from "@bloknote/reverse-geocoding-data";

import { postOverpassWithRetries, downloadOverpassData } from "./download.ts";
import { applyOsc, parseOsc, type OscChanges, type OscElement } from "./osc.ts";
import { WORLD_CLIMBING_OUTPUT, WORLD_CLIMBING_QUERY, matchesWorldClimbingQuery } from "./world-points.ts";
import type { OverpassRequest } from "@bloknote/common";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `fn` over `items` with at most `limit` concurrent invocations. */
async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<void> {
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (index < items.length) await fn(items[index++]!);
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Incremental updates from the OSM replication diffs (issue #416): raw caches bootstrapped from
// Overpass are brought up to date with the .osc change files that planet.osm.org publishes every
// hour and every day. A full Overpass download only happens when the cache is missing or too old,
// or when the incremental update keeps failing — both methods are always tried before failing.
// ---------------------------------------------------------------------------------------------

/** Error that retrying cannot fix: the cache is missing, invalid, or beyond the replication window */
class PermanentDiffError extends Error {}

type DiffLevel = "hour" | "day";

const PLANET_REPLICATION = "https://planet.osm.org/replication";
/** Full Overpass refreshes happen when the cached snapshot is older than this (issue #416) */
const MAX_DIFF_AGE_DAYS = 31;
/** Hourly diffs for fresh caches, daily ones beyond that */
const HOUR_DIFF_WINDOW_HOURS = 72;
const MAX_DIFF_FILES: Record<DiffLevel, number> = { hour: 96, day: 40 };
// The .osc files come from planet.osm.org (static files, not Overpass), so they download in
// parallel; the Overpass refetch queries themselves run strictly one at a time (issue #285).
const DIFF_DOWNLOADS_IN_PARALLEL = 4;
const DIFF_ATTEMPTS = 3;
const DIFF_RETRY_DELAY = 30_000;

interface DiffState {
  seq: number;
  timestamp: number;
  iso: string;
}

/** Replication sequences are stored nine digits at a time: 5729167 lives in 005/729/167 */
function replicationPath(seq: number): string {
  return [Math.floor(seq / 1e6), Math.floor(seq / 1e3) % 1e3, seq % 1e3]
    .map((part) => String(part).padStart(3, "0"))
    .join("/");
}

const stateMemo = new Map<string, Promise<DiffState>>();

function fetchState(level: DiffLevel, seq: number | "latest"): Promise<DiffState> {
  const key = `${level}/${seq}`;
  let state = stateMemo.get(key);
  if (!state) {
    const url =
      seq === "latest"
        ? `${PLANET_REPLICATION}/${level}/state.txt`
        : `${PLANET_REPLICATION}/${level}/${replicationPath(seq)}.state.txt`;
    state = (async () => {
      const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
      const text = await response.text();
      const sequence = Number(text.match(/^seq(?:uenceNumber)?=(\d+)/m)?.[1]);
      const iso = text
        .match(/^timestamp=(.+)/m)?.[1]
        ?.replace(/\\/g, "")
        .trim();
      const timestamp = iso ? Date.parse(iso) : NaN;
      if (!Number.isFinite(sequence) || !Number.isFinite(timestamp)) {
        throw new Error(`unrecognized replication state: ${url}`);
      }
      return { seq: sequence, timestamp, iso: iso! };
    })().catch((e) => {
      stateMemo.delete(key);
      throw e;
    });
    stateMemo.set(key, state);
  }
  return state;
}

interface DiffWindow {
  level: DiffLevel;
  /** First sequence to apply, and how many there are */
  first: number;
  count: number;
  /** ISO timestamp of the newest available diff, the data time the cache reaches when applied */
  timestamp: string;
}

/**
 * Finds the replication diffs covering the time since `fromMs`: the level (hourly for fresh
 * caches, daily beyond that), the first sequence to apply, and how many there are. Throws a
 * PermanentDiffError when the snapshot is too old for incremental updating.
 */
async function diffWindow(fromMs: number): Promise<DiffWindow> {
  const level: DiffLevel = (Date.now() - fromMs) / 3.6e6 <= HOUR_DIFF_WINDOW_HOURS ? "hour" : "day";
  const interval = level === "hour" ? 3.6e6 : 86.4e6;
  const latest = await fetchState(level, "latest");
  const ageDays = (latest.timestamp - fromMs) / 86.4e6;
  if (ageDays > MAX_DIFF_AGE_DAYS) {
    throw new PermanentDiffError(
      `snapshot is ${Math.round(ageDays)} days old, beyond the ${MAX_DIFF_AGE_DAYS}-day replication window`,
    );
  }
  if (latest.timestamp <= fromMs) return { level, first: latest.seq, count: 0, timestamp: latest.iso };
  // Walk from an estimate to the first diff whose period ends after the snapshot
  let seq = Math.max(1, latest.seq - Math.ceil((latest.timestamp - fromMs) / interval) - 2);
  for (let i = 0; i < 12; i++) {
    const state = await fetchState(level, seq);
    if (state.timestamp <= fromMs) {
      if (seq >= latest.seq) break;
      seq++;
      continue;
    }
    if (seq === 1) break;
    const previous = Math.max(1, seq - Math.max(1, Math.ceil((state.timestamp - fromMs) / interval)));
    if (previous === seq) break;
    seq = previous;
  }
  while (seq < latest.seq && (await fetchState(level, seq)).timestamp <= fromMs) seq++;
  const count = latest.seq - seq + 1;
  if (count > MAX_DIFF_FILES[level]) {
    throw new PermanentDiffError(`${count} ${level} diffs to apply, more than the cap of ${MAX_DIFF_FILES[level]}`);
  }
  return { level, first: seq, count, timestamp: latest.iso };
}

const diffMemo = new Map<string, Promise<OscChanges>>();

/**
 * Downloads and parses one replication diff, keeping only the created/modified elements matching
 * `selector` (the diffs hold the whole planet's edits, and are shared between caches using the
 * same selector through `filterKey`). Deletions carry no tags: they are kept whole and pruned by
 * id on application.
 */
function diffChanges(
  level: DiffLevel,
  seq: number,
  filterKey: string,
  selector: (tags: Record<string, string>) => boolean,
): Promise<OscChanges> {
  const key = `${level}/${seq}/${filterKey}`;
  let changes = diffMemo.get(key);
  if (!changes) {
    changes = (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          const url = `${PLANET_REPLICATION}/${level}/${replicationPath(seq)}.osc.gz`;
          const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
          if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`);
          const xml = gunzipSync(Buffer.from(await response.arrayBuffer())).toString("utf8");
          const parsed = parseOsc(xml);
          return {
            create: parsed.create.filter((el) => selector(el.tags ?? {})),
            modify: parsed.modify.filter((el) => selector(el.tags ?? {})),
            remove: parsed.remove,
          };
        } catch (e) {
          if (attempt >= 2) throw e;
          console.warn(
            `Failed to download the ${level} OSM diff ${seq} (${e instanceof Error ? e.message : e}), retrying`,
          );
          await sleep(15_000);
        }
      }
    })().catch((e) => {
      diffMemo.delete(key);
      throw e;
    });
    diffMemo.set(key, changes);
  }
  return changes;
}

interface DiffUpdateOptions {
  /** Matches the tags of the elements the cache holds (its Overpass query selectors, as a predicate) */
  selector: (tags: Record<string, string>) => boolean;
  /** Stable name of the selector, so caches using the same one share the downloaded diffs */
  filterKey: string;
  /** Overpass output statements over the `.all` set, used to re-fetch the changed elements with
   * their coordinates (the ones of the bootstrap query) */
  out: string;
  subject: string;
  onRetry?: (error: string) => void;
}

const REFETCH_IDS_PER_QUERY = 2500;

/**
 * Brings a raw Overpass cache up to date by applying the OSM replication diffs published since its
 * snapshot (issue #416): created and modified elements are re-fetched from Overpass with their
 * coordinates and fresh metadata (.osc files only carry node references), deleted elements are
 * pruned. The cache timestamp advances to the last applied diff, so the next run resumes from
 * there, and the whole update is atomic: nothing is written unless every diff was applied.
 * Throws a PermanentDiffError when the cache is missing, invalid, or too old to update.
 */
async function updateCacheWithDiffs(cachePath: string, options: DiffUpdateOptions): Promise<void> {
  if (!existsSync(cachePath)) throw new PermanentDiffError(`no cache at ${cachePath}`);
  let cache: OverpassRequest;
  try {
    cache = JSON.parse(await readFile(cachePath, "utf8"));
  } catch {
    throw new PermanentDiffError(`invalid cache at ${cachePath}`);
  }
  if (!Array.isArray(cache.elements)) throw new PermanentDiffError(`invalid cache at ${cachePath}`);
  const from = cache.osm3s?.timestamp_osm_base ?? "";
  const fromMs = Date.parse(from);
  if (!Number.isFinite(fromMs)) throw new PermanentDiffError(`cache at ${cachePath} has no usable OSM timestamp`);

  const window = await diffWindow(fromMs);
  if (window.count === 0) {
    console.log(`${options.subject}: already up to date with the OSM replication diffs (${from})`);
    return;
  }
  console.log(`${options.subject}: applying ${window.count} ${window.level} OSM diffs (${from} → ${window.timestamp})`);

  const sequences = Array.from({ length: window.count }, (_, i) => window.first + i);
  await runPool(sequences, DIFF_DOWNLOADS_IN_PARALLEL, (seq) =>
    diffChanges(window.level, seq, options.filterKey, options.selector),
  );

  const byId = new Map(cache.elements.map((el) => [`${el.type}/${el.id}`, el]));
  const refetch = new Map<string, OscElement>();
  for (const seq of sequences) {
    for (const [key, changed] of applyOsc(
      byId,
      await diffChanges(window.level, seq, options.filterKey, options.selector),
      options.selector,
    )) {
      refetch.set(key, changed);
    }
  }

  // One Overpass query per chunk re-fetches the changed elements with their geometry (cliffs) or
  // center (climbing): explicit id queries are cheap even for thousands of elements
  let refetched = 0;
  const keys = [...refetch.keys()];
  for (let i = 0; i < keys.length; i += REFETCH_IDS_PER_QUERY) {
    const selectors: Record<"node" | "way" | "relation", string[]> = { node: [], way: [], relation: [] };
    for (const key of keys.slice(i, i + REFETCH_IDS_PER_QUERY)) {
      const [type, id] = key.split("/");
      selectors[type as keyof typeof selectors]!.push(id!);
    }
    const query = `[out:json][timeout:600];(${Object.entries(selectors)
      .filter(([, ids]) => ids.length > 0)
      .map(([type, ids]) => `${type}(id:${ids.join(",")})`)
      .join(";")};)->.all;${options.out}`;
    const data = await postOverpassWithRetries(query, {
      subject: `${options.subject} (changed elements)`,
      onRetry: options.onRetry,
    });
    for (const el of data.elements as OverpassRequest["elements"]) {
      const key = `${el.type}/${el.id}`;
      const existing = byId.get(key);
      if (!existing || (existing.version ?? 0) <= (el.version ?? 0)) {
        byId.set(key, el);
        refetched++;
      }
    }
  }

  cache.elements = [...byId.values()];
  cache.osm3s = { ...cache.osm3s!, timestamp_osm_base: window.timestamp };
  await mkdir(dirname(cachePath), { recursive: true });
  const temporaryPath = `${cachePath}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(cache));
  await rename(temporaryPath, cachePath);
  console.log(
    `${options.subject}: cache updated to OSM data of ${window.timestamp} ` +
      `(${byId.size} elements, ${refetched} re-fetched from Overpass, ${keys.length - refetched} pruned)`,
  );
}

/**
 * Keeps a raw Overpass cache current: applies the OSM replication diffs on top of it (issue #416),
 * falling back to a full Overpass download when the cache is missing or too old, or when the
 * incremental update keeps failing. When even the full download fails but a cache exists, it is
 * kept as is: a stale dataset is better than a failed build.
 */
async function ensureFreshOverpassData(
  cachePath: string,
  bootstrapQuery: string,
  options: DiffUpdateOptions & { force?: boolean; overpassCh?: boolean },
): Promise<string> {
  const { force = false, overpassCh = true, ...diffOptions } = options;
  const bootstrap = () =>
    downloadOverpassData(bootstrapQuery, cachePath, {
      force: true,
      onRetry: diffOptions.onRetry,
      overpassCh,
      subject: diffOptions.subject,
      // The download is filtered with the diff selector (issue #421): the query selects a wide
      // superset of the cache, and the predicate narrows it locally
      filter: diffOptions.selector,
    });
  if (!force) {
    for (let attempt = 1; ; attempt++) {
      try {
        await updateCacheWithDiffs(cachePath, diffOptions);
        return cachePath;
      } catch (e) {
        if (e instanceof PermanentDiffError) break;
        const message = e instanceof Error ? e.message : String(e);
        if (attempt >= DIFF_ATTEMPTS) break;
        console.warn(
          `${diffOptions.subject}: incremental OSM update failed (${message.slice(0, 300)}), ` +
            `retrying in ${DIFF_RETRY_DELAY / 1000} s (${DIFF_ATTEMPTS - attempt} tries left)`,
        );
        await sleep(DIFF_RETRY_DELAY);
      }
    }
    try {
      return await bootstrap();
    } catch (e) {
      if (!existsSync(cachePath)) throw e;
      console.warn(
        `${diffOptions.subject}: full download failed too (${e instanceof Error ? e.message : e}); keeping the existing cache`,
      );
      return cachePath;
    }
  }
  return bootstrap();
}

/** Downloads and caches the worldwide climbing data, keeping it current with the OSM diffs (issue #416). */
export async function downloadClimbingData(
  outputFilePath: string,
  { force = false, onRetry }: { force?: boolean; onRetry?: (error: string) => void } = {},
): Promise<string> {
  return ensureFreshOverpassData(outputFilePath, WORLD_CLIMBING_QUERY, {
    selector: matchesWorldClimbingQuery,
    filterKey: "climbing",
    out: WORLD_CLIMBING_OUTPUT,
    subject: "climbing data",
    force,
    onRetry,
  });
}

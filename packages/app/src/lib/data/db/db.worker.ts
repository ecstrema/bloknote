import sqlite3InitModule, { type Database } from "@sqlite.org/sqlite-wasm";
import type { DataJSON } from "@bloknote/common";
import { featureToType, getName } from "#lib/data/parse/data.js";
import { getParentSlug, isRoutePartSlug } from "#lib/helpers/slug.js";
import {
  computeClimbStats,
  emptySectorStats,
  getCoordinates,
  getGrade,
  getGradeReference,
  gradeTags,
  mergeSectorStats,
  type SectorStats,
} from "@bloknote/osm-climbing";
import type { OsmFeature } from "osm-api";
import { getColorFromGrade } from "#lib/data/network/grade.js";
import { buildSectorContour, extractRouteStyle, FEATURE_COLORS, ROUTE_STYLE_COLORS } from "@bloknote/osm-climbing";
import type {
  DbRequest,
  DbResponse,
  MapElementFeature,
  MapElementFeatureCollection,
  NearbyCandidate,
  OsmRefEntry,
  TickRouteMatch,
  ViewportBbox,
} from "./types";
import {
  getSubtreeDiagnosticStatus,
  type DiagnosticStatus,
  type GlobalDiagnosticsResult,
} from "#lib/data/parse/diagnostics.js";
import { scanAllDiagnostics } from "./all-diagnostics.js";
import { buildFilterQuery, toMatchQuery } from "./filter-query.js";

/** Bump when the tables change: the database is then downloaded again */
const SCHEMA = 9;

let dbPromise: Promise<{ db: Database; persistent: boolean; opfsUsable: boolean }> | undefined;
const subtreeStatsCache = new Map<string, SectorStats>();
const diagnosticsStatusCache = new Map<string, DiagnosticStatus | undefined>();
let globalDiagnosticsCache: GlobalDiagnosticsResult | undefined;
/** Full map feature collection, memoized per dataset version (issue #518): the map and the
 * logbook heatmap both ask for it, and recomputing the ~100k-feature scan per request is slow. */
let allMapElementsCache: { version: string; data: MapElementFeatureCollection } | undefined;
let statsRevision = 0;

function invalidateStats(slug: string) {
  statsRevision++;
  globalDiagnosticsCache = undefined;
  // The map feature collection embeds the element data: any element write invalidates it
  allMapElementsCache = undefined;
  let current: string | undefined = slug;
  while (current !== undefined) {
    subtreeStatsCache.delete(current);
    diagnosticsStatusCache.delete(current);
    current = getParentSlug(current);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * OPFS sync access handles are exclusive: while the pool of another tab holds them, requests hang
 * forever instead of failing. A short probe on a scratch file tells whether OPFS works at all,
 * which distinguishes "another tab is using the database" from "the browser has no OPFS".
 */
async function probeOpfs(): Promise<boolean> {
  try {
    await withTimeout(
      (async () => {
        const root = await navigator.storage.getDirectory();
        const name = ".bloknote-opfs-probe";
        const handle = await root.getFileHandle(name, { create: true });
        const access = await (
          handle as FileSystemFileHandle & { createSyncAccessHandle(): { close(): void } }
        ).createSyncAccessHandle();
        access.close();
        await root.removeEntry(name);
      })(),
      3000,
    );
    return true;
  } catch {
    return false;
  }
}

let pool: Awaited<ReturnType<typeof installPool>> | undefined;

function openDb() {
  dbPromise ??= (async () => {
    const sqlite3 = await sqlite3InitModule();
    let db: Database;
    let persistent = false;
    let opfsUsable = false;
    try {
      pool = await installPool(sqlite3);
      db = new pool.OpfsSAHPoolDb("/bloknote.sqlite3");
      persistent = true;
      opfsUsable = true;
    } catch (err) {
      console.warn("Persistent database unavailable, using the in-memory fallback:", err);
      opfsUsable = await probeOpfs();
      db = new sqlite3.oo1.DB(":memory:");
    }
    db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
    return { db, persistent, opfsUsable };
  })();
  return dbPromise;
}

/** Wipes the local database: closes it, then removes every OPFS file of the pool (issue #369) */
async function destroyDb(): Promise<void> {
  const opened = await dbPromise?.catch(() => undefined);
  dbPromise = undefined;
  try {
    opened?.db.close();
  } catch {
    // Already closed or never opened: nothing to keep
  }
  await pool?.wipeFiles();
  pool = undefined;
}

/** When a leader tab closes, the browser releases its OPFS sync handles asynchronously: the newly
 * elected leader could briefly fail to install the pool and wrongly fall back to memory, so a
 * short retry loop bridges the handoff (issue #208) */
async function installPool(sqlite3: Awaited<ReturnType<typeof sqlite3InitModule>>) {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await withTimeout(sqlite3.installOpfsSAHPoolVfs({ name: "bloknote" }), 10_000);
    } catch (err) {
      lastErr = err;
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function createSchema(db: Database) {
  subtreeStatsCache.clear();
  diagnosticsStatusCache.clear();
  allMapElementsCache = undefined;
  db.exec(`
    DROP TABLE IF EXISTS elements;
    DROP TABLE IF EXISTS places;
    CREATE TABLE elements (
      slug TEXT PRIMARY KEY, parent_slug TEXT NOT NULL, data TEXT NOT NULL, type TEXT NOT NULL, grade_ref REAL,
      discipline TEXT, stat_style TEXT,
      osm_ref TEXT,
      lat REAL, lon REAL
    );
    CREATE INDEX elements_parent ON elements (parent_slug);
    CREATE INDEX elements_osm_ref ON elements (osm_ref);
    -- Bbox columns for the viewport-scoped map queries (issue #518): a lat/lon index turns them
    -- into range scans instead of a json_extract pass over every row
    CREATE INDEX elements_geo ON elements (lat, lon);
    CREATE VIRTUAL TABLE places USING fts5(
      name, slug UNINDEXED,
      tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
    );
  `);
}

/** Representative coordinates of an element for the lat/lon columns (null for regions) */
function elementCoords(feature: DataJSON): [number | null, number | null] {
  if (feature.type === "geographic") return [null, null];
  const coords = getCoordinates(feature);
  return [coords?.lat ?? null, coords?.lon ?? null];
}

/** Caps the SQLite page cache in low-data mode, paired with the existing low-data setting (issue #518) */
function applyMemoryPragmas(db: Database, lowData: boolean | undefined) {
  if (!lowData) return;
  // Negative cache_size means kibibytes: ~2 MB instead of the larger default
  db.exec("PRAGMA cache_size = -2000");
}

function getMeta(db: Database, key: string): string | undefined {
  return db.selectValue("SELECT value FROM meta WHERE key = ?", [key]) as string | undefined;
}

let buildPromise: Promise<void> | undefined;
const buildIds = new Set<number>();

/** Progress goes to every tab that asked for the build, not only to the first requester */
function postBuildProgress(loaded: number, total: number | undefined, phase: "download" | "parsing") {
  for (const id of buildIds) self.postMessage({ id, type: "progress", loaded, total, phase } satisfies DbResponse);
}

async function buildDatabase(
  url: string,
  version: string,
  bytes: number | undefined,
  fallbackUrl: string | undefined,
  id: number,
  changes?: { from: string; url: string; bytes?: number },
) {
  buildIds.add(id);
  // Several tabs can ask for the same build (a tab opened on an empty database, a replayed
  // request after a leader handoff): they share the running one instead of racing on downloads
  // and db.transaction (issue #208)
  buildPromise ??= doBuild(url, version, bytes, fallbackUrl, changes).finally(() => {
    buildPromise = undefined;
  });
  try {
    await buildPromise;
  } finally {
    buildIds.delete(id);
  }
}

const INSERT_ELEMENT_SQL =
  "INSERT INTO elements (slug, parent_slug, data, type, grade_ref, discipline, stat_style, osm_ref, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

/** Inserts one dataset record into the prepared statements, computing the indexed columns */
function insertDatasetRecord(
  slug: string,
  feature: DataJSON,
  data: string,
  insertElement: ReturnType<Database["prepare"]>,
  insertPlace: ReturnType<Database["prepare"]>,
) {
  const gradeRef = feature.type === "geographic" ? undefined : getGradeReference(feature.tags ?? {});
  // computeClimbStats is the most expensive part of the build: compute it once per element
  // and reuse it for both indexed columns
  const stats = feature.type === "geographic" ? undefined : computeClimbStats(feature);
  const [lat, lon] = elementCoords(feature);
  insertElement
    .bind([
      slug,
      getParentSlug(slug) ?? "",
      data,
      featureToType(feature) ?? "other",
      gradeRef ?? null,
      stats?.disciplines.map((entry) => entry.type).join(",") || null,
      stats?.disciplines.flatMap((entry) => entry.styles.map((style) => style.style)).join(",") || null,
      feature.type === "geographic" ? null : `${feature.type}-${feature.id}`,
      lat,
      lon,
    ])
    .stepReset();
  const name = getName(feature);
  // Route parts (positional slugs under a route) are not searchable: they have no page of
  // their own, and matching one by name (ticks, logbook areas) would link to nothing
  if (name && !isRoutePartSlug(slug)) insertPlace.bind([name, slug]).stepReset();
}

/** Drops the tables and prepares the insert statements, inside an open transaction */
function beginBuild(db: Database) {
  createSchema(db);
  db.exec("DELETE FROM meta;");
  return {
    insertElement: db.prepare(INSERT_ELEMENT_SQL),
    insertPlace: db.prepare("INSERT INTO places (name, slug) VALUES (?, ?)"),
  };
}

/** Writes the version marker and commits; called only when every record was inserted */
function commitBuild(db: Database, version: string) {
  db.exec({ sql: "INSERT INTO meta (key, value) VALUES ('version', ?)", bind: [`${version}:${SCHEMA}`] });
  db.exec("COMMIT");
}

/**
 * Streams the NDJSON dataset (`slug\tfeature` per line, issue #518): records are parsed and
 * inserted as the response arrives, so the decoded document never sits in memory, and each raw
 * JSON line goes into the data column without a parse/stringify round trip. The old single-blob
 * build held the whole string plus the parsed record map while building — a ~150–250 MB transient
 * peak on top of SQLite WASM that exhausted the memory of old phones.
 */
async function buildFromNdjson(db: Database, res: Response, version: string, total: number | undefined) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let loaded = 0;
  db.exec("BEGIN");
  const { insertElement, insertPlace } = beginBuild(db);
  try {
    const insertLine = (line: string) => {
      const tab = line.indexOf("\t");
      if (tab <= 0) return;
      const slug = line.slice(0, tab);
      const json = line.slice(tab + 1);
      insertDatasetRecord(slug, JSON.parse(json) as DataJSON, json, insertElement, insertPlace);
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.length;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line) insertLine(line);
      }
      // Parsing and inserting is slow: report progress so the UI can show how far along it is
      postBuildProgress(loaded, total, "parsing");
    }
    const rest = buffer.trim();
    if (rest) insertLine(rest);
    commitBuild(db, version);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    insertElement.finalize();
    insertPlace.finalize();
  }
}

/** Legacy fallback for datasets published before NDJSON: one JSON blob, fully materialized */
async function buildFromJsonBlob(db: Database, res: Response, version: string, total: number | undefined) {
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  const reader = res.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    postBuildProgress(loaded, total, "download");
  }
  const records: Record<string, DataJSON> = JSON.parse(await new Blob(chunks as BlobPart[]).text());
  db.exec("BEGIN");
  const { insertElement, insertPlace } = beginBuild(db);
  try {
    const slugs = Object.keys(records);
    for (let i = 0; i < slugs.length; i++) {
      const feature = records[slugs[i]!]!;
      insertDatasetRecord(slugs[i]!, feature, JSON.stringify(feature), insertElement, insertPlace);
      if (i % 2000 === 0) postBuildProgress(i, slugs.length, "parsing");
    }
    commitBuild(db, version);
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    insertElement.finalize();
    insertPlace.finalize();
  }
}

async function doBuild(
  url: string,
  version: string,
  bytes: number | undefined,
  fallbackUrl: string | undefined,
  changes?: { from: string; url: string; bytes?: number },
) {
  const { db } = await openDb();
  // A replayed request or another tab may already have built this exact version
  if (getMeta(db, "version") === `${version}:${SCHEMA}`) return;
  // The incremental changeset (issue #692): applies in a fraction of the full download when the
  // local dataset is exactly the one the changeset was computed from, on the current schema.
  // Any mismatch or failure falls back to the full download below.
  if (changes) {
    const [localVersion, localSchema] = (getMeta(db, "version") ?? "").split(":");
    if (localVersion === changes.from && localSchema === String(SCHEMA)) {
      try {
        await applyChanges(db, changes, version);
        return;
      } catch (err) {
        console.warn("Could not apply the incremental changeset, falling back to the full download:", err);
      }
    }
  }
  let res = await fetch(url);
  let ndjson = true;
  if (!res.ok && fallbackUrl) {
    // Older published datasets only ship the single-blob download.json
    ndjson = false;
    res = await fetch(fallbackUrl);
  }
  if (!res.ok) throw new Error(`Failed to download ${url}: ${res.status}`);
  // Prefer the exact decompressed size published in data-version.json: with gzip/brotli the
  // transfer content-length is smaller than the bytes read from the decoded stream, which made
  // the percentage go way above 100%. Fall back to content-length for unencoded responses.
  const length = Number(res.headers.get("content-length"));
  const total = bytes ?? (length > 0 && !res.headers.get("content-encoding") ? length : undefined);
  if (ndjson) await buildFromNdjson(db, res, version, total);
  else await buildFromJsonBlob(db, res, version, total);
}

/**
 * Applies the published incremental changeset (issue #692): `slug\tjson` lines upsert a record
 * (deleting the previous row first, so the indexed columns are recomputed) and `slug\tnull`
 * deletes one. Every write happens in one transaction: a failure rolls back to the previous
 * version, and the caller falls back to the full download. The schema is left untouched — the
 * caller only applies a changeset when the local database already has the current schema.
 */
async function applyChanges(db: Database, changes: { url: string; bytes?: number }, version: string) {
  const res = await fetch(changes.url);
  if (!res.ok) throw new Error(`Failed to download ${changes.url}: ${res.status}`);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let loaded = 0;
  db.exec("BEGIN");
  try {
    const deleteElement = db.prepare("DELETE FROM elements WHERE slug = ?");
    const deletePlace = db.prepare("DELETE FROM places WHERE slug = ?");
    const insertElement = db.prepare(INSERT_ELEMENT_SQL);
    const insertPlace = db.prepare("INSERT INTO places (name, slug) VALUES (?, ?)");
    const applyLine = (line: string) => {
      const tab = line.indexOf("\t");
      if (tab <= 0) return;
      const slug = line.slice(0, tab);
      const json = line.slice(tab + 1);
      deleteElement.bind([slug]).stepReset();
      deletePlace.bind([slug]).stepReset();
      if (json === "null") return;
      insertDatasetRecord(slug, JSON.parse(json) as DataJSON, json, insertElement, insertPlace);
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.length;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line) applyLine(line);
      }
      postBuildProgress(loaded, changes.bytes, "parsing");
    }
    const rest = buffer.trim();
    if (rest) applyLine(rest);
    deleteElement.finalize();
    deletePlace.finalize();
    insertElement.finalize();
    insertPlace.finalize();
    commitBuild(db, version);
    // The cached subtree stats and the memoized map collection hold pre-update data
    statsRevision++;
    subtreeStatsCache.clear();
    diagnosticsStatusCache.clear();
    globalDiagnosticsCache = undefined;
    allMapElementsCache = undefined;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Streams the subtree rows from SQLite one row at a time. A big subtree (the whole world is
 * ~100k elements and ~45MB of JSON) materialized at once exhausted the memory of mobile
 * browsers and crashed the app while computing the graphs (issue #364).
 */
function* iterateSubtreeRows(
  db: Database,
  rootSlug: string,
): Generator<{ slug: string; parentSlug: string; feature: DataJSON }> {
  const stmt = db.prepare(
    rootSlug === ""
      ? "SELECT slug, parent_slug, data FROM elements"
      : // The range scan narrows to the subtree via the primary key index, and the substr
        // condition keeps siblings sharing a string prefix (e.g. `…/seine-et-marne2`) out
        "SELECT slug, parent_slug, data FROM elements WHERE slug = ? OR (slug >= ? AND slug < ? AND substr(slug, 1, ?) = ?)",
  );
  try {
    if (rootSlug !== "") {
      stmt.bind([rootSlug, `${rootSlug}/`, subtreeUpper(rootSlug), rootSlug.length + 1, `${rootSlug}/`]);
    }
    while (stmt.step()) {
      const slug = stmt.get(0) as string;
      const parentSlug = stmt.get(1) as string;
      const feature = JSON.parse(stmt.get(2) as string) as DataJSON;
      yield { slug, parentSlug, feature };
    }
  } finally {
    stmt.finalize();
  }
}

async function computeSubtreeStats(
  db: Database,
  rootSlug: string,
): Promise<{ stats: SectorStats; children: Record<string, SectorStats> }> {
  const revision = statsRevision;

  // The whole subtree is already cached (a previous identical run): only the direct children
  // need resolving, from the cache or from their own row for the leaves.
  if (subtreeStatsCache.has(rootSlug)) {
    // Children of a route element are parts of it: they carry no stats of their own
    const parent = db.selectValue("SELECT data FROM elements WHERE slug = ?", [rootSlug]) as string | undefined;
    if (parent && featureToType(JSON.parse(parent)) === "route") {
      return { stats: subtreeStatsCache.get(rootSlug)!, children: {} };
    }
    const children: Record<string, SectorStats> = {};
    for (const [slug, data] of db.selectArrays(
      // The world root (the empty slug) is its own parent in the dataset: it holds no stats and is
      // not a child of itself
      "SELECT slug, data FROM elements WHERE parent_slug = ? AND slug != ?",
      [rootSlug, rootSlug],
    )) {
      const cached = subtreeStatsCache.get(slug as string);
      if (cached) {
        children[slug as string] = cached;
        continue;
      }
      const feature = JSON.parse(data as string) as DataJSON;
      children[slug as string] =
        feature.type === "geographic" ? emptySectorStats() : computeClimbStats(feature as OsmFeature);
    }
    return { stats: subtreeStatsCache.get(rootSlug)!, children };
  }

  // Per-element stats and children lists, built while streaming the rows. Each feature is
  // dropped as soon as its stats are computed, so only the (small) stats stay in memory.
  const ownStats = new Map<string, SectorStats>();
  const childSlugs = new Map<string, string[]>();
  // Slugs of the route elements of the subtree: their children are parts of the route, skipped
  // entirely so they do not inflate the stats (parents sort before their children in the walk)
  const routeParents = new Set<string>();
  let rows = 0;
  for (const { slug, parentSlug, feature } of iterateSubtreeRows(db, rootSlug)) {
    // Registered before the skip: a skipped segment way is itself a route element, its own
    // points must be skipped as well
    if (feature.type !== "geographic" && featureToType(feature) === "route") routeParents.add(slug);
    if (routeParents.has(parentSlug)) continue;
    childSlugs.set(parentSlug, (childSlugs.get(parentSlug) ?? []).concat(slug));
    ownStats.set(slug, feature.type === "geographic" ? emptySectorStats() : computeClimbStats(feature as OsmFeature));
    if (++rows % 500 === 0) await new Promise((resolve) => setTimeout(resolve));
  }

  // Bottom-up aggregation over an explicit stack: recursion on the world tree creates tens of
  // thousands of pending promises. Each child aggregate is folded into its parent and released,
  // so only the aggregates worth caching (and the root's result) stay in memory.
  const aggregates = new Map<string, SectorStats>();
  const stack: { slug: string; entered: boolean }[] = [{ slug: rootSlug, entered: false }];
  let computations = 0;
  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (!frame.entered) {
      // Subtrees cached by a previous run are used as-is
      if (aggregates.has(frame.slug) || subtreeStatsCache.has(frame.slug)) continue;
      stack.push({ slug: frame.slug, entered: true });
      for (const child of childSlugs.get(frame.slug) ?? []) stack.push({ slug: child, entered: false });
      continue;
    }
    const children = childSlugs.get(frame.slug) ?? [];
    const aggregate = mergeSectorStats([
      ownStats.get(frame.slug) ?? emptySectorStats(),
      ...children.map((child) => subtreeStatsCache.get(child) ?? aggregates.get(child) ?? emptySectorStats()),
    ]);
    ownStats.delete(frame.slug);
    if (frame.slug !== rootSlug) {
      // Consumed by the parent during its own merge
      for (const child of children) aggregates.delete(child);
      if (revision === statsRevision && children.length > 0) subtreeStatsCache.set(frame.slug, aggregate);
    }
    aggregates.set(frame.slug, aggregate);
    if (++computations % 500 === 0) await new Promise((resolve) => setTimeout(resolve));
  }

  const rootChildren = childSlugs.get(rootSlug) ?? [];
  const result = {
    stats: aggregates.get(rootSlug) ?? emptySectorStats(),
    children: Object.fromEntries(
      rootChildren.map((slug) => [slug, subtreeStatsCache.get(slug) ?? aggregates.get(slug) ?? emptySectorStats()]),
    ),
  };
  if (revision === statsRevision) {
    subtreeStatsCache.set(rootSlug, result.stats);
    // Return the cached (shared) instances so subsequent callers reuse them
    return {
      stats: subtreeStatsCache.get(rootSlug)!,
      children: Object.fromEntries(
        rootChildren.map((slug) => [slug, subtreeStatsCache.get(slug) ?? result.children[slug]!]),
      ),
    };
  }
  return computeSubtreeStats(db, rootSlug);
}

/** Lowercases, strips diacritics and punctuation: used to compare route and area names (issue #154) */
function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Name variants of a route query: the full name, and without a trailing pitch suffix like "(L1)" */
function nameVariants(name: string): string[] {
  const base = normalizeName(name);
  const variants = new Set<string>(base ? [base] : []);
  const withoutPitch = base.replace(/ (l|pitch) \d+$/, "").trim();
  if (withoutPitch && withoutPitch !== base) variants.add(withoutPitch);
  return [...variants];
}

/** Normalizes a hierarchical location — an array of segments (shallowest first) or a raw string
 * using "> ", " - ", or ": " separators (CSV exports) — into segments, deepest first */
function areaSegments(area?: string | string[]): string[] {
  return (Array.isArray(area) ? area : (area ?? "").split(/\s*>\s*|\s+-\s+|\s*:\s*/))
    .map((segment) => segment.trim())
    .filter(Boolean)
    .reverse()
    .slice(0, 4);
}

/** Area candidates matching a name by FTS */
function matchAreaCandidates(db: Database, query: string): { slug: string; data: DataJSON }[] {
  const match = toMatchQuery(query);
  if (!match) return [];
  const areas = db.selectArrays(
    `SELECT e.slug, e.data FROM places JOIN elements e ON e.slug = places.slug
     WHERE places MATCH ? AND e.type = 'area' LIMIT 5`,
    [match],
  );
  // Areas whose name is exactly the queried segment first: FTS prefixes otherwise match loosely
  // ("Sector 5 & 6" would match "sector-5-boulder-6" before the crag actually meant)
  const target = normalizeName(query);
  return areas
    .map(([slug, json]) => ({ slug: slug as string, data: JSON.parse(json as string) }))
    .sort(
      (a, b) =>
        (normalizeName((b.data as OsmFeature).tags?.name ?? "") === target ? 1 : 0) -
        (normalizeName((a.data as OsmFeature).tags?.name ?? "") === target ? 1 : 0),
    );
}

/** Token subsets tried for one hint segment, grouped by how many tokens were dropped: the full name first, then dropping leading and trailing tokens */
function relaxedTokenQueries(segment: string): string[][] {
  const tokens = segment.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const levels: string[][] = [];
  for (let drop = 0; drop < tokens.length; drop++) {
    const level: string[] = [];
    for (let dropStart = 0; dropStart <= drop; dropStart++) {
      const dropEnd = drop - dropStart;
      if (dropStart + dropEnd >= tokens.length) continue;
      const subset = tokens.slice(dropStart, tokens.length - dropEnd);
      level.push(subset.map((t) => `"${t}"*`).join(" "));
    }
    if (level.length > 0) levels.push(level);
  }
  return levels;
}

/**
 * Matches one location-hint segment against regions and areas. The FTS AND-query is relaxed
 * token by token (dropping leading ones first) because logbook hints carry noise the OSM names
 * do not have: "15. Laurentides", "3: Main Wall", "Thakhek (Pha Tam Kam)" (issue #154).
 */
function matchSegmentCandidates(db: Database, segment: string): { slug: string; data: DataJSON }[] {
  const target = normalizeName(segment);
  const targetTokens = new Set(target.split(" ").filter(Boolean));
  const best = new Map<string, { slug: string; data: DataJSON; rank: number }>();
  // Collect candidates from the full query and two relaxation levels before ranking: the loosest
  // level alone often matches noise ("Boulders") while the right one sits one level further
  const levels = relaxedTokenQueries(segment).slice(0, 3);
  for (const level of levels) {
    for (const subset of level) {
      const subsetName = normalizeName(subset.replaceAll('"', ""));
      // Common tokens ("north", "15") match many places: shallower slugs (regions) first, so the
      // LIMIT does not cut them off in favour of deep namesakes
      const rows = db.selectArrays(
        `SELECT e.slug, e.data FROM places JOIN elements e ON e.slug = places.slug
         WHERE places MATCH ? AND e.type IN ('geographic', 'area') ORDER BY length(e.slug) ASC LIMIT 10`,
        [subset],
      );
      for (const [slug, json] of rows) {
        if (best.has(slug as string)) continue;
        const data = JSON.parse(json as string) as DataJSON;
        // Regions keep their name at the top level, OSM elements in their tags (see getName)
        const name = normalizeName(getName(data) ?? "");
        const nameTokens = name.split(" ").filter(Boolean);
        // Exact full name, then a name that is exactly the relaxed subset, then a name whose
        // tokens are all part of the hint segment. Anything looser (rank 3) is dropped: the
        // remaining FTS prefixes only match by coincidence ("International" matching a route
        // called "International No hand contest") and derail the whole chain.
        const rank =
          name === target
            ? 0
            : name === subsetName
              ? 1
              : nameTokens.length > 0 && nameTokens.every((t) => targetTokens.has(t))
                ? 2
                : 3;
        if (rank <= 2) best.set(slug as string, { slug: slug as string, data, rank });
      }
    }
    if (best.size > 0 && [...best.values()].some((c) => c.rank <= 1)) break;
  }
  return [...best.values()]
    .sort((a, b) => a.rank - b.rank || a.slug.length - b.slug.length || a.slug.localeCompare(b.slug))
    .slice(0, 5)
    .map(({ slug, data }) => ({ slug, data }));
}

/**
 * Walks a hierarchical location hint from its shallowest segment down (issue #154): each segment
 * must match a region or area below the previous one, so the hint's own hierarchy disambiguates
 * the names ("Sarcophage" is only kept when it sits under the matched Mont-King, not in France).
 * A segment with no descendant match is skipped: logbooks often name levels that OSM does not
 * have, while deeper segments still exist ("Val-David" missing, "Elizabeth Boulder" present).
 */
function matchAreaChain(db: Database, segments: string[]): ({ slug: string; data: DataJSON } | null)[] {
  const chain: ({ slug: string; data: DataJSON } | null)[] = [];
  let parentSlug = "";
  for (const segment of segments) {
    let best: { slug: string; data: DataJSON } | undefined;
    for (const candidate of matchSegmentCandidates(db, segment)) {
      if (parentSlug && candidate.slug !== parentSlug && !candidate.slug.startsWith(`${parentSlug}/`)) continue;
      if (!best || candidate.slug.length < best.slug.length) best = candidate;
    }
    if (best) {
      chain.push(best);
      parentSlug = best.slug;
    } else {
      chain.push(null);
    }
  }
  return chain;
}

/** How many areas may be scanned per tick query, to bound the subtree scans */
const MATCH_TICK_MAX_AREAS = 4;
/** How many route candidates are returned per tick query */
const MATCH_TICK_MAX_ROUTES = 5;

/** Upper bound for an index range scan over all slugs starting with `prefix` (no slug contains
 * U+FFFF, so anything below it and above the prefix starts with the prefix) */
function subtreeUpper(prefix: string): string {
  return `${prefix}\uffff`;
}

function scanAreaSubtree(
  db: Database,
  areaSlug: string,
  variants: string[],
  results: TickRouteMatch[],
  seenSlugs: Set<string>,
) {
  // The slug range uses the primary key index: `substr(slug, 1, ?) = ?` forced a full scan of
  // every route for each area, which made matching a long logbook crawl (issue #239). Only the
  // `area/` subtree is scanned: `matchAreaCandidates` only returns areas, so the `slug = area`
  // arm of the old condition never matched a route anyway.
  const prefix = `${areaSlug}/`;
  const rows = db.selectArrays(
    `SELECT slug, parent_slug, data FROM elements
     WHERE type = 'route' AND slug >= ? AND slug < ? LIMIT 2000`,
    [prefix, subtreeUpper(prefix)],
  );
  for (const [slug, parentSlug, json] of rows) {
    if (results.length >= MATCH_TICK_MAX_ROUTES) return;
    if (seenSlugs.has(slug as string)) continue;
    const data = JSON.parse(json as string) as DataJSON;
    const base = normalizeName((data as OsmFeature).tags?.name ?? "");
    if (!base || !variants.includes(base)) continue;
    seenSlugs.add(slug as string);
    results.push({ slug: slug as string, parentSlug: parentSlug as string, data });
  }
}

/**
 * Finds routes named like the queried tick inside the areas given by the CSV (issue #154).
 * The location hierarchy is tried deepest first (the wall is more specific than the country).
 * A fallback matches the route name globally, but only when the slug path mentions one of the
 * area segments: routes sometimes sit directly under a region while the logbook names its crag.
 * `areaCache` lets consecutive ticks from the same crag reuse the expensive area lookups.
 */
function matchTickQuery(
  db: Database,
  query: { name: string; area?: string | string[] },
  areaCache?: Map<string, { slug: string; data: DataJSON }[]>,
): TickRouteMatch[] {
  const variants = nameVariants(query.name);
  if (variants.length === 0 || !query.area) return [];

  const segments = areaSegments(query.area);
  const results: TickRouteMatch[] = [];
  const seenSlugs = new Set<string>();
  const visitedAreas = new Set<string>();

  for (const segment of segments) {
    if (results.length >= MATCH_TICK_MAX_ROUTES || visitedAreas.size >= MATCH_TICK_MAX_AREAS) break;
    let candidates = areaCache?.get(segment);
    if (!candidates) {
      candidates = matchAreaCandidates(db, segment);
      areaCache?.set(segment, candidates);
    }
    for (const area of candidates) {
      if (results.length >= MATCH_TICK_MAX_ROUTES || visitedAreas.size >= MATCH_TICK_MAX_AREAS) break;
      if (visitedAreas.has(area.slug)) continue;
      visitedAreas.add(area.slug);
      scanAreaSubtree(db, area.slug, variants, results, seenSlugs);
    }
  }
  if (results.length > 0) return results;

  const match = toMatchQuery(query.name);
  if (!match) return [];
  const rows = db.selectArrays(
    `SELECT e.slug, e.data FROM places JOIN elements e ON e.slug = places.slug
     WHERE places MATCH ? AND e.type = 'route' LIMIT 20`,
    [match],
  );
  const segmentBases = segments.map(normalizeName);
  for (const [slug, json] of rows) {
    if (results.length >= MATCH_TICK_MAX_ROUTES) break;
    if (seenSlugs.has(slug as string)) continue;
    const data = JSON.parse(json as string) as DataJSON;
    const base = normalizeName((data as OsmFeature).tags?.name ?? "");
    if (!base || !variants.includes(base)) continue;
    // The slug path must mention one of the CSV's area segments (slugified names)
    const components = (slug as string).split("/").map((c) => normalizeName(c.replaceAll("-", " ")));
    if (!components.some((c) => segmentBases.includes(c))) continue;
    const parentSlug = (slug as string).split("/").slice(0, -1).join("/");
    results.push({ slug: slug as string, parentSlug, data });
  }
  return results;
}

interface Search {
  stmt: ReturnType<Database["prepare"]>;
  running: boolean;
  cancelled: boolean;
}
const searches = new Map<number, Search>();

function endSearch(searchId: number) {
  searches.get(searchId)?.stmt.finalize();
  searches.delete(searchId);
}

const BATCH_SIZE = 200;

/** Streams matches until the time budget is spent. Returns true when there are no more rows. */
async function runSearch(searchId: number, search: Search, budgetMs: number): Promise<boolean> {
  const deadline = performance.now() + budgetMs;
  search.running = true;
  try {
    for (;;) {
      const slugs: string[] = [];
      let finished = false;
      while (slugs.length < BATCH_SIZE) {
        if (!search.stmt.step()) {
          finished = true;
          break;
        }
        slugs.push(search.stmt.get(0) as string);
      }
      if (slugs.length > 0) self.postMessage({ type: "matchBatch", searchId, slugs } satisfies DbResponse);
      if (finished) {
        endSearch(searchId);
        return true;
      }
      if (performance.now() > deadline) return false;
      // Lets cancellations and other requests run between batches
      await new Promise((resolve) => setTimeout(resolve));
      if (search.cancelled) {
        endSearch(searchId);
        return true;
      }
    }
  } finally {
    search.running = false;
  }
}

/**
 * World scan of every tagging diagnostic (issue #468), computed by {@link scanAllDiagnostics} in
 * all-diagnostics.ts and cached until any local edit invalidates it.
 */
async function scanAllDiagnosticsCached(db: Database): Promise<GlobalDiagnosticsResult> {
  globalDiagnosticsCache ??= await scanAllDiagnostics(db, iterateSubtreeRows(db, ""));
  return globalDiagnosticsCache;
}

/** Map feature properties of a route, shared by the map queries (issue #518) */
function routeFeatureProperties(slug: string, tags: Record<string, string>) {
  const routeStyle = extractRouteStyle(tags);
  const strokeColor = ROUTE_STYLE_COLORS[routeStyle] ?? "#64748b";
  let fillColor = "#94a3b8";
  let gradeStr: string | undefined;
  const gradeObj = getGrade(tags)?.v;
  if (gradeObj) {
    gradeStr = gradeObj.v;
    if (gradeObj.scale !== "unknown") {
      fillColor = getColorFromGrade(gradeObj.v, gradeObj.scale);
    }
  }
  return {
    slug,
    name: tags.name ?? "Unnamed",
    elementType: "route" as const,
    routeStyle,
    grade: gradeStr,
    fillColor,
    strokeColor,
    href: "",
  };
}

/**
 * Route point features straight from SQL (issue #518): the logbook heatmap used to pull the full
 * map collection a second time just to filter route dots on the main thread. Route parts whose
 * parent is itself a route are excluded, like the map collection does.
 */
function buildRouteDots(db: Database, bbox?: ViewportBbox): MapElementFeatureCollection {
  const rows = db.selectArrays(
    `SELECT slug, data FROM elements
     WHERE type = 'route' AND lat IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM elements p WHERE p.slug = elements.parent_slug AND p.type = 'route')
       ${bbox ? "AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?" : ""}`,
    bbox ? [bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon] : [],
  );
  const features: MapElementFeature[] = [];
  for (const [slug, dataJson] of rows) {
    const item = JSON.parse(dataJson as string);
    const lat = item.lat ?? item.center?.lat;
    const lon = item.lon ?? item.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: routeFeatureProperties(slug as string, item.tags ?? {}),
    });
  }
  return { type: "FeatureCollection", features };
}

async function handle(req: DbRequest): Promise<DbResponse> {
  const { db, persistent, opfsUsable } = await openDb();
  switch (req.type) {
    case "status": {
      applyMemoryPragmas(db, req.lowData);
      const hasData = getMeta(db, "version") !== undefined;
      return {
        id: req.id,
        type: "status",
        // The strict version check protects the update flow; `hasData` lets the main thread serve
        // a populated (possibly stale) database when there is no better option (issue #580)
        ready: getMeta(db, "version") === `${req.version}:${SCHEMA}`,
        hasData,
        persistent,
        opfsUsable,
      };
    }
    case "build":
      applyMemoryPragmas(db, req.lowData);
      await buildDatabase(req.url, req.version, req.bytes, req.fallbackUrl, req.id, req.changes);
      return { id: req.id, type: "status", ready: true, hasData: true, persistent, opfsUsable };
    case "destroy":
      await destroyDb();
      subtreeStatsCache.clear();
      diagnosticsStatusCache.clear();
      globalDiagnosticsCache = undefined;
      allMapElementsCache = undefined;
      return { id: req.id, type: "destroyed" };
    case "getNode": {
      const data = db.selectValue("SELECT data FROM elements WHERE slug = ?", [req.slug]) as string | undefined;
      return { id: req.id, type: "node", data: data === undefined ? undefined : JSON.parse(data) };
    }
    case "getChildren": {
      // Children of a route element (a route way, a via ferrata relation) are parts of it:
      // bottom/top points, split segments and their own points. They stay in the dataset but are
      // omitted from the tree: the route is the single sidebar entry, and its OSM data shows them.
      const parent = db.selectValue("SELECT data FROM elements WHERE slug = ?", [req.slug]) as string | undefined;
      if (parent && featureToType(JSON.parse(parent)) === "route") {
        return { id: req.id, type: "children", data: {} };
      }
      const rows = db.selectArrays(
        // The world root (the empty slug) is its own parent in the dataset: it is not a child of itself
        "SELECT slug, data FROM elements WHERE parent_slug = ? AND slug != ?",
        [req.slug, req.slug],
      );
      const data = Object.fromEntries(rows.map(([slug, json]) => [slug as string, JSON.parse(json as string)]));
      return { id: req.id, type: "children", data };
    }
    case "getSubtreeElements": {
      const limit = req.limit ?? 2000;
      const rows = req.slug
        ? db.selectArrays(
            "SELECT slug, data FROM elements WHERE type != 'geographic' AND (slug = ? OR substr(slug, 1, ?) = ?) LIMIT ?",
            [req.slug, req.slug.length + 1, `${req.slug}/`, limit + 1],
          )
        : db.selectArrays("SELECT slug, data FROM elements WHERE type != 'geographic' LIMIT ?", [limit + 1]);
      const truncated = rows.length > limit;
      const data = Object.fromEntries(
        (truncated ? rows.slice(0, limit) : rows).map(([slug, json]) => [slug as string, JSON.parse(json as string)]),
      );
      return { id: req.id, type: "subtreeElements", data, truncated };
    }
    case "getSubtreeImageTags": {
      // Only the rows carrying an image tag are read (issue #600): the subtree of a region is far
      // too big to stream like getSubtreeElements, whose 2000-element cap cut the image lists short
      const keyMatch =
        "(je.key = 'image' OR je.key = 'wikimedia_commons' OR je.key GLOB 'image:[0-9]*' OR je.key GLOB 'wikimedia_commons:[0-9]*')";
      const rows = req.slug
        ? db.selectArrays(
            `SELECT je.value FROM elements e, json_each(e.data, '$.tags') je
             WHERE e.type != 'geographic' AND (slug = ? OR substr(slug, 1, ?) = ?) AND ${keyMatch}`,
            [req.slug, req.slug.length + 1, `${req.slug}/`],
          )
        : db.selectArrays(
            `SELECT je.value FROM elements e, json_each(e.data, '$.tags') je
             WHERE e.type != 'geographic' AND ${keyMatch}`,
          );
      return { id: req.id, type: "subtreeImageTags", values: [...new Set(rows.map((row) => row[0] as string))] };
    }
    case "getAllDiagnostics":
      return { id: req.id, type: "allDiagnostics", data: await scanAllDiagnosticsCached(db) };
    case "getDiagnosticsStatus": {
      if (diagnosticsStatusCache.has(req.slug)) {
        return { id: req.id, type: "diagnosticsStatus", status: diagnosticsStatusCache.get(req.slug) };
      }
      const rows = req.slug
        ? db.selectArrays(
            "SELECT slug, data FROM elements WHERE type != 'geographic' AND (slug = ? OR substr(slug, 1, ?) = ?) LIMIT ?",
            [req.slug, req.slug.length + 1, `${req.slug}/`, 2001],
          )
        : db.selectArrays("SELECT slug, data FROM elements WHERE type != 'geographic' LIMIT 2001");
      const parsed = rows
        .slice(0, 2000)
        .map(([slug, json]) => [slug as string, JSON.parse(json as string) as DataJSON] as const);
      const bySlug = new Map(parsed);
      // Children of a route element are parts of it: excluded from the subtree diagnostics, they
      // would report the bottom/top points of a way route as duplicates of the route itself
      const features = Object.fromEntries(
        parsed.filter(([slug, feature]) => {
          if (feature.type === "geographic") return true;
          const parent = bySlug.get(getParentSlug(slug) ?? "");
          return !parent || parent.type === "geographic" || featureToType(parent) !== "route";
        }),
      );
      const status = getSubtreeDiagnosticStatus(features);
      const cached = rows.length <= 2000 || status !== "clean" ? status : undefined;
      diagnosticsStatusCache.set(req.slug, cached);
      return { id: req.id, type: "diagnosticsStatus", status: cached };
    }
    case "getSubtreeStats":
      return { id: req.id, type: "subtreeStats", data: await computeSubtreeStats(db, req.slug) };
    case "getGradeUsage": {
      const paths = gradeTags.map(([key]) => `$.tags.${JSON.stringify(key)}`);
      const expressions = paths.map(() => "SUM(CASE WHEN json_extract(data, ?) IS NOT NULL THEN 1 ELSE 0 END)");
      const row = db.selectArrays(`SELECT ${expressions.join(", ")} FROM elements`, paths)[0] ?? [];
      const usage: Record<string, number> = {};
      for (const [, scale] of gradeTags) {
        if (!(scale in usage)) usage[scale] = 0;
      }
      gradeTags.forEach(([, scale], index) => {
        usage[scale] = (usage[scale] ?? 0) + Number(row[index] ?? 0);
      });
      const aidPath = `$.tags.${JSON.stringify(gradeTags.find(([, scale]) => scale === "Aid")![0])}`;
      const cleanAid = Number(
        db.selectValue("SELECT COUNT(*) FROM elements WHERE upper(json_extract(data, ?)) GLOB 'C*'", [aidPath]) ?? 0,
      );
      usage.CleanAid = cleanAid;
      usage.Aid = Math.max(0, (usage.Aid ?? 0) - cleanAid);
      return { id: req.id, type: "gradeUsage", data: usage };
    }
    case "getElements": {
      const data: Record<string, DataJSON> = {};
      for (let i = 0; i < req.slugs.length; i += 500) {
        const chunk = req.slugs.slice(i, i + 500);
        const rows = db.selectArrays(
          `SELECT slug, data FROM elements WHERE slug IN (${chunk.map(() => "?").join(", ")})`,
          chunk,
        );
        for (const [slug, json] of rows) data[slug as string] = JSON.parse(json as string) as DataJSON;
      }
      return { id: req.id, type: "elements", data };
    }
    case "getOnlyFilterMatch": {
      const query = buildFilterQuery(req.filters, "slug, data");
      if (!query) return { id: req.id, type: "onlyFilterMatch", data: undefined };
      const rows = db.selectArrays(`${query.sql} LIMIT 2`, query.bind);
      const data =
        rows.length === 1
          ? { slug: rows[0]![0] as string, feature: JSON.parse(rows[0]![1] as string) as DataJSON }
          : undefined;
      return { id: req.id, type: "onlyFilterMatch", data };
    }
    case "getTopLevel": {
      // Places directly under a geographic folder, with their coordinates (center for ways and relations)
      const rows = db.selectArrays(`
        SELECT slug, json_extract(data, '$.tags.name'),
          COALESCE(json_extract(data, '$.lat'), json_extract(data, '$.center.lat')),
          COALESCE(json_extract(data, '$.lon'), json_extract(data, '$.center.lon'))
        FROM elements
        WHERE type != 'geographic' AND parent_slug IN (SELECT slug FROM elements WHERE type = 'geographic')
      `);
      const data = rows.flatMap(([slug, name, lat, lon]) =>
        typeof lat === "number" && typeof lon === "number"
          ? [{ slug: slug as string, name: (name as string | null) ?? undefined, lat, lon }]
          : [],
      );
      return { id: req.id, type: "topLevel", data };
    }
    case "getMapElements": {
      const version = getMeta(db, "version") ?? "";
      if (!req.bbox && allMapElementsCache?.version === version) {
        return { id: req.id, type: "mapElements", data: allMapElementsCache.data };
      }
      // Without a bbox the whole collection is built (memoized per dataset version); a bbox query
      // is an index range scan over the lat/lon columns, so the main thread only ever holds one
      // screen of features instead of the ~100k of the full collection (issue #518)
      const rows = db.selectArrays(
        `SELECT slug, type, parent_slug, data
         FROM elements
         WHERE type != 'geographic' AND lat IS NOT NULL
           ${req.bbox ? "AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?" : ""}`,
        req.bbox ? [req.bbox.minLat, req.bbox.maxLat, req.bbox.minLon, req.bbox.maxLon] : [],
      );

      const parsedItems: {
        slug: string;
        type: string;
        parentSlug: string;
        lat: number;
        lon: number;
        item: any;
      }[] = [];
      const nodeCoords = new Map<number, [number, number]>();
      /** Positions of every child element by parent slug, for the enclosing contours (issue #444) */
      const childPoints = new Map<string, [number, number][]>();

      for (const [slug, type, parentSlug, dataJson] of rows) {
        const item = JSON.parse(dataJson as string);
        const lat = item.lat ?? item.center?.lat;
        const lon = item.lon ?? item.center?.lon;
        if (typeof lat !== "number" || typeof lon !== "number") continue;

        if (item.type === "node") {
          nodeCoords.set(item.id, [lon, lat]);
        }

        if (parentSlug) {
          if (!childPoints.has(parentSlug as string)) {
            childPoints.set(parentSlug as string, []);
          }
          childPoints.get(parentSlug as string)!.push([lon, lat]);
        }

        parsedItems.push({
          slug: slug as string,
          type: type as string,
          parentSlug: parentSlug as string,
          lat,
          lon,
          item,
        });
      }

      const parsedBySlug = new Map(parsedItems.map((entry) => [entry.slug, entry.item]));
      const features: MapElementFeature[] = [];

      for (const { slug, type, parentSlug, lat, lon, item } of parsedItems) {
        // Children of a route element (a route way, a via ferrata relation) are parts of it:
        // bottom/top points, split segments and their own points. The route is the single map
        // entry, drawn as a line by the way-line layer.
        const parent = parsedBySlug.get(parentSlug);
        if (parent && parent.type !== "geographic" && featureToType(parent) === "route") continue;
        const tags = item.tags ?? {};
        const isCliff = tags.natural === "cliff";

        if (isCliff) {
          // Cliffs should be paths made out of their nodes, not circles
          let coords: [number, number][] = [];
          if (item.type === "way" && Array.isArray(item.geometry) && item.geometry.length > 1) {
            // The pipeline injects the whole way geometry into the tree cliff ways (issue #441)
            coords = item.geometry.map((p: { lon: number; lat: number }) => [p.lon, p.lat] as [number, number]);
          } else if (item.type === "way" && Array.isArray(item.nodes)) {
            coords = item.nodes.map((id: number) => nodeCoords.get(id)).filter(Boolean) as [number, number][];
          }
          if (coords.length < 2) {
            // Short line segment path through node/center
            coords = [
              [lon - 0.00015, lat],
              [lon + 0.00015, lat],
            ];
          }
          features.push({
            type: "Feature",
            geometry: { type: "LineString", coordinates: coords },
            properties: {
              slug,
              name: tags.name ?? "Cliff",
              elementType: "cliff",
              fillColor: "transparent",
              strokeColor: FEATURE_COLORS.cliff.fill,
              href: "",
            },
          });
          continue;
        }

        if (type === "route") {
          const properties = routeFeatureProperties(slug, tags);
          // Routes mapped as ways are drawn along their nodes, like cliffs (issue #135)
          if (item.type === "way" && Array.isArray(item.nodes)) {
            const coords = item.nodes.map((id: number) => nodeCoords.get(id)).filter(Boolean) as [number, number][];
            if (coords.length >= 2) {
              features.push({
                type: "Feature",
                geometry: { type: "LineString", coordinates: coords },
                properties,
              });
              continue;
            }
          }
          features.push({
            type: "Feature",
            geometry: { type: "Point", coordinates: [lon, lat] },
            properties,
          });
          continue;
        }

        if (type === "area") {
          const points = childPoints.get(slug);
          if (points && points.length > 0) {
            // Area/crag with children: show as a path enclosing all of them instead of a center
            // point — a semi transparent fill without border, so nested areas stack (issue #444)
            const contour = buildSectorContour(points);
            if (contour.length >= 3) {
              features.push({
                type: "Feature",
                geometry: { type: "Polygon", coordinates: [contour] },
                properties: {
                  slug,
                  name: tags.name ?? "Unnamed",
                  elementType: "sector",
                  fillColor: FEATURE_COLORS.area.fill,
                  strokeColor: "transparent",
                  href: "",
                },
              });
              continue;
            }
          }
          // Area without children: show as general area point
          features.push({
            type: "Feature",
            geometry: { type: "Point", coordinates: [lon, lat] },
            properties: {
              slug,
              name: tags.name ?? "Unnamed",
              elementType: "area",
              fillColor: FEATURE_COLORS.area.fill,
              strokeColor: FEATURE_COLORS.area.stroke,
              href: "",
            },
          });
          continue;
        }

        if (type === "gym") {
          features.push({
            type: "Feature",
            geometry: { type: "Point", coordinates: [lon, lat] },
            properties: {
              slug,
              name: tags.name ?? "Unnamed",
              elementType: "gym",
              fillColor: FEATURE_COLORS.gym.fill,
              strokeColor: FEATURE_COLORS.gym.stroke,
              href: "",
            },
          });
        }
      }

      const data: MapElementFeatureCollection = { type: "FeatureCollection", features };
      // Only the full collection is memoized: bbox results differ per viewport
      if (!req.bbox) allMapElementsCache = { version, data };
      return { id: req.id, type: "mapElements", data };
    }
    case "getRouteDots":
      return { id: req.id, type: "routeDots", data: buildRouteDots(db, req.bbox) };
    case "getOsmRefs": {
      const data: Record<string, OsmRefEntry> = {};
      for (const ref of req.refs) {
        const rows = db.selectArrays("SELECT slug, data FROM elements WHERE osm_ref = ?", [ref]);
        if (rows[0]) data[ref] = { slug: rows[0][0] as string, data: JSON.parse(rows[0][1] as string) };
      }
      return { id: req.id, type: "osmRefs", data };
    }
    case "matchTicks": {
      // Area-scoped matching for the tick import (issue #154): the area from the CSV locates the
      // crag/sector(s), then route names are matched inside their subtrees. Name-only matches are
      // useless: without an area, no candidates are returned.
      const data: TickRouteMatch[][] = [];
      // Logbooks usually repeat the same crag for many ticks: share the area lookups (issue #239)
      const areaCache = new Map<string, { slug: string; data: DataJSON }[]>();
      for (const query of req.queries) {
        data.push(matchTickQuery(db, query, areaCache));
      }
      return { id: req.id, type: "tickMatches", data };
    }
    case "matchAreas": {
      const data: { slug: string; data: DataJSON }[][] = [];
      for (const query of req.queries) {
        data.push(matchAreaCandidates(db, query));
      }
      return { id: req.id, type: "areaMatches", data };
    }
    case "matchAreaChain": {
      return { id: req.id, type: "areaChain", chain: matchAreaChain(db, req.segments) };
    }
    case "upsertElement": {
      // Insert local edits (including temporary elements) into the working dataset.
      const { slug, feature } = req;
      const type = featureToType(feature) ?? "other";
      const parentSlug = slug.includes("/") ? slug.slice(0, slug.lastIndexOf("/")) : "";
      const [lat, lon] = elementCoords(feature);
      const upsert = db.prepare(
        `INSERT INTO elements (slug, parent_slug, data, type, grade_ref, discipline, stat_style, osm_ref, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET parent_slug = excluded.parent_slug, data = excluded.data,
           type = excluded.type, grade_ref = excluded.grade_ref, discipline = excluded.discipline,
           stat_style = excluded.stat_style, osm_ref = excluded.osm_ref, lat = excluded.lat, lon = excluded.lon`,
      );
      const name = getName(feature);
      upsert
        .bind([
          slug,
          parentSlug,
          JSON.stringify(feature),
          type,
          getGradeReference(feature.tags ?? {}) ?? null,
          computeClimbStats(feature)
            .disciplines.map((entry) => entry.type)
            .join(",") || null,
          computeClimbStats(feature)
            .disciplines.flatMap((entry) => entry.styles.map((style) => style.style))
            .join(",") || null,
          `${feature.type}-${feature.id}`,
          lat,
          lon,
        ])
        .stepReset();
      db.exec({ sql: "DELETE FROM places WHERE slug = ?", bind: [slug] });
      if (name) db.exec({ sql: "INSERT INTO places (name, slug) VALUES (?, ?)", bind: [name, slug] });
      invalidateStats(slug);
      return { id: req.id, type: "elementUpserted" };
    }
    case "deleteElement": {
      db.exec({ sql: "DELETE FROM elements WHERE slug = ?", bind: [req.slug] });
      db.exec({ sql: "DELETE FROM places WHERE slug = ?", bind: [req.slug] });
      invalidateStats(req.slug);
      return { id: req.id, type: "elementDeleted" };
    }
    case "getNearbyElements": {
      // Degrees per meter: 111320m per latitude degree, longitude shrinks with cos(latitude)
      const latDelta = req.radiusMeters / 111_320;
      const lonDelta = req.radiusMeters / (111_320 * Math.cos((req.lat * Math.PI) / 180));
      const rows = db.selectArrays(
        `
        SELECT data FROM elements
        WHERE type != 'geographic'
          AND json_extract(data, '$.tags.name') IS NOT NULL
          AND lat BETWEEN ? AND ?
          AND lon BETWEEN ? AND ?
        LIMIT 500
        `,
        [req.lat - latDelta, req.lat + latDelta, req.lon - lonDelta, req.lon + lonDelta],
      );
      const data: NearbyCandidate[] = rows.flatMap(([json]) => {
        const feature = JSON.parse(json as string) as DataJSON;
        if (feature.type === "geographic") return [];
        const coordinates = getCoordinates(feature);
        return [
          {
            type: feature.type,
            id: feature.id,
            name: feature.tags?.name,
            latitude: coordinates?.lat,
            longitude: coordinates?.lon,
            grade: getGrade(feature.tags ?? {})?.v.v,
          },
        ];
      });
      return { id: req.id, type: "nearbyElements", data };
    }
    case "filterStart": {
      const query = buildFilterQuery(req.filters);
      if (!query) return { id: req.id, type: "matchPause", exhausted: true };
      const stmt = db.prepare(query.sql);
      stmt.bind(query.bind);
      const search: Search = { stmt, running: false, cancelled: false };
      searches.set(req.searchId, search);
      return { id: req.id, type: "matchPause", exhausted: await runSearch(req.searchId, search, req.budgetMs) };
    }
    case "filterMore": {
      const search = searches.get(req.searchId);
      if (!search) return { id: req.id, type: "matchPause", exhausted: true };
      return { id: req.id, type: "matchPause", exhausted: await runSearch(req.searchId, search, req.budgetMs) };
    }
    case "filterCancel": {
      const search = searches.get(req.searchId);
      if (search) {
        search.cancelled = true;
        if (!search.running) endSearch(req.searchId);
      }
      return { id: req.id, type: "matchPause", exhausted: true };
    }
  }
}

self.onmessage = async (event: MessageEvent<DbRequest>) => {
  try {
    self.postMessage(await handle(event.data));
  } catch (err) {
    self.postMessage({ id: event.data.id, type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};

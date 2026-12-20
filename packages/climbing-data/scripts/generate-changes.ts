/**
 * Generates the incremental changeset between the previously published dataset and the freshly
 * generated one (issue #692): `changes.ndjson` holds `slug\tjson` lines for inserted and updated
 * records and `slug\tnull` lines for the deleted ones, and `data-version.json` gains a
 * `changes: { from, count, bytes }` field. Clients on the previous version then apply the
 * changeset instead of re-downloading the whole dataset. Measured churn is ~1% of the records
 * per week (~1 MB raw), far below the full ~45 MB download.
 *
 * Run after the data pipeline (deploy workflow and netlify build), before the site build. When
 * the previous dataset cannot be fetched, or the diff is too big to be worth it, the script
 * exits without publishing a changeset: clients fall back to the full download.
 *
 * Options:
 *   --previous-base <url>    base URL of the previously published static API
 *                            (default: https://bloknote.org/api/world)
 *   --previous-file <path>   diff against a local dataset file instead of downloading it
 *   --previous-version <n>   version to record as the changeset `from` (default: fetched from
 *                            the previous data-version.json at the base URL)
 *   --max-ratio <ratio>      skip the changeset when more than this share of the records changed
 *                            (default: 0.25 — past that, the full download is the simpler path)
 */
import { createReadStream, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const WORLD_DIR = join(dirname(fileURLToPath(import.meta.url)), "../build/world");
const CHANGES_FILE = join(WORLD_DIR, "changes.ndjson");
const VERSION_FILE = join(WORLD_DIR, "data-version.json");
const PREVIOUS_BASE = process.env.PREVIOUS_BASE ?? "https://bloknote.org/api/world";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const maxRatio = Number(option("max-ratio") ?? 0.25);

interface VersionFile {
  version: number;
  bytes?: number;
  ndjson_bytes?: number;
  changes?: { from: number; count: number; bytes: number };
}

const next = JSON.parse(readFileSync(VERSION_FILE, "utf8")) as VersionFile;
if (typeof next.ndjson_bytes !== "number") {
  console.warn("The generated dataset does not ship the NDJSON format: no changeset.");
  process.exit(0);
}

// The previous version document: its version is the `from` of the changeset
const previousVersionOption = option("previous-version");
let previousVersion: number | undefined;
if (previousVersionOption !== undefined) {
  previousVersion = Number(previousVersionOption);
} else {
  const previousVersionRes = await fetch(`${PREVIOUS_BASE}/data-version.json`, { cache: "no-store" });
  if (!previousVersionRes.ok) {
    console.warn(`Could not fetch the previous data-version.json (${previousVersionRes.status}): no changeset.`);
    process.exit(0);
  }
  previousVersion = ((await previousVersionRes.json()) as { version: number }).version;
}
if (previousVersion === next.version) {
  console.log("The published version is already the generated one: no changeset.");
  process.exit(0);
}

/** The previous records by slug: json line content, exactly as published */
const previousRecords = new Map<string, string>();
const previousFile = option("previous-file");
const previousInput = previousFile
  ? createReadStream(previousFile, { encoding: "utf8" })
  : Readable.fromWeb(
      (await fetch(`${PREVIOUS_BASE}/download.ndjson`, { cache: "no-store" }).then((res) => {
        if (!res.ok || !res.body) throw new Error(`download.ndjson request failed (${res.status})`);
        return res.body;
      })) as import("stream/web").ReadableStream,
    );

for await (const line of createInterface({ input: previousInput, crlfDelay: Infinity })) {
  const tab = line.indexOf("\t");
  if (tab <= 0) continue;
  previousRecords.set(line.slice(0, tab), line.slice(tab + 1));
}
if (previousRecords.size === 0) {
  console.warn("The previous dataset is empty: no changeset.");
  process.exit(0);
}

// Stream the new dataset and emit the diff: upserts for new or changed records, deletes for the
// slugs missing from the new dataset
const upserts: string[] = [];
let changed = 0;
const newSlugs = new Set<string>();
for await (const line of createInterface({
  input: createReadStream(join(WORLD_DIR, "download.ndjson"), { encoding: "utf8" }),
  crlfDelay: Infinity,
})) {
  const tab = line.indexOf("\t");
  if (tab <= 0) continue;
  const slug = line.slice(0, tab);
  const json = line.slice(tab + 1);
  newSlugs.add(slug);
  if (previousRecords.get(slug) === json) continue;
  changed++;
  upserts.push(line);
}
const deletions = [...previousRecords.keys()].filter((slug) => !newSlugs.has(slug));
const count = changed + deletions.length;

// A diff touching most of the dataset (schema or serialization change) is not worth it
if (count > previousRecords.size * maxRatio) {
  console.warn(
    `${count} of ${previousRecords.size} records changed: over the ${(maxRatio * 100).toFixed(0)}% cap, no changeset.`,
  );
  if (existsSync(CHANGES_FILE)) rmSync(CHANGES_FILE);
  delete next.changes;
  writeFileSync(VERSION_FILE, JSON.stringify(next, null, 2) + "\n");
  process.exit(0);
}

const changesBody = `${upserts.join("\n")}${upserts.length > 0 ? "\n" : ""}${deletions.map((slug) => `${slug}\tnull`).join("\n")}${deletions.length > 0 ? "\n" : ""}`;
writeFileSync(CHANGES_FILE, changesBody);
next.changes = { from: previousVersion!, count, bytes: Buffer.byteLength(changesBody) };
writeFileSync(VERSION_FILE, JSON.stringify(next, null, 2) + "\n");
console.log(
  `Wrote the changeset ${previousVersion} -> ${next.version}: ${changed} updates, ${deletions.length} deletions, ${next.changes.bytes} bytes.`,
);
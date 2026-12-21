/** The rows of the elements and places tables: the dataset build and the local edits on top of it */
import type { Database } from "@sqlite.org/sqlite-wasm";
import type { DataJSON } from "@bloknote/common";
import type { OsmFeature } from "osm-api";
import { computeClimbStats, getCoordinates, getGradeReference } from "@bloknote/osm-climbing";
import { featureToType, getName } from "#lib/data/parse/data.js";
import { getParentSlug, isRoutePartSlug } from "#lib/helpers/slug.js";
import type { LocalEdit } from "./types";

/**
 * The dataset tables, dropped and created again by every build. The local edits are cleared with
 * them: the fresh dataset has none.
 */
export const ELEMENT_TABLES_SQL = `
    DROP TABLE IF EXISTS elements;
    DROP TABLE IF EXISTS places;
    DELETE FROM local_edits;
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
`;

/**
 * The dataset row of every slug a local edit wrote to, from before its first edit (data is null
 * when the slug was absent): the dataset can always be put back exactly
 */
export const LOCAL_EDITS_TABLE_SQL = "CREATE TABLE IF NOT EXISTS local_edits (slug TEXT PRIMARY KEY, data TEXT)";

/** Representative coordinates of an element for the lat/lon columns (null for regions) */
function elementCoords(feature: DataJSON): [number | null, number | null] {
  if (feature.type === "geographic") return [null, null];
  const coords = getCoordinates(feature);
  return [coords?.lat ?? null, coords?.lon ?? null];
}

export const INSERT_ELEMENT_SQL =
  "INSERT INTO elements (slug, parent_slug, data, type, grade_ref, discipline, stat_style, osm_ref, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

/** Inserts one dataset record into the prepared statements, computing the indexed columns */
export function insertDatasetRecord(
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

/**
 * Writes a local edit (a null feature deletes the element), first keeping the dataset row of the
 * slug in local_edits when it is the first edit there, so {@link restoreDataset} can put it back
 */
export function writeElement(db: Database, slug: string, feature: OsmFeature | null) {
  db.exec({
    sql: "INSERT OR IGNORE INTO local_edits (slug, data) VALUES (?, (SELECT data FROM elements WHERE slug = ?))",
    bind: [slug, slug],
  });
  db.exec({ sql: "DELETE FROM elements WHERE slug = ?", bind: [slug] });
  db.exec({ sql: "DELETE FROM places WHERE slug = ?", bind: [slug] });
  if (feature) {
    const insertElement = db.prepare(INSERT_ELEMENT_SQL);
    const insertPlace = db.prepare("INSERT INTO places (name, slug) VALUES (?, ?)");
    insertDatasetRecord(slug, feature, JSON.stringify(feature), insertElement, insertPlace);
    insertElement.finalize();
    insertPlace.finalize();
  }
}

/** Puts back the dataset row of every locally edited slug, dropping the local edits; returns their slugs */
export function restoreDataset(db: Database): string[] {
  const rows = db.selectArrays("SELECT slug, data FROM local_edits") as [string, string | null][];
  if (rows.length === 0) return [];
  const insertElement = db.prepare(INSERT_ELEMENT_SQL);
  const insertPlace = db.prepare("INSERT INTO places (name, slug) VALUES (?, ?)");
  for (const [slug, data] of rows) {
    db.exec({ sql: "DELETE FROM elements WHERE slug = ?", bind: [slug] });
    db.exec({ sql: "DELETE FROM places WHERE slug = ?", bind: [slug] });
    if (data !== null) insertDatasetRecord(slug, JSON.parse(data) as DataJSON, data, insertElement, insertPlace);
  }
  insertElement.finalize();
  insertPlace.finalize();
  db.exec("DELETE FROM local_edits");
  return rows.map(([slug]) => slug);
}

/**
 * Writes pending edits in one transaction; returns the slugs whose rows changed. `sync` first
 * puts the dataset back under every earlier edit, so the database then holds the dataset plus
 * exactly these edits. `accept` makes pushed edits the new dataset rows instead.
 */
export function applyLocalEdits(db: Database, edits: LocalEdit[], mode: "sync" | "accept"): string[] {
  const touched = new Set<string>();
  db.exec("BEGIN");
  try {
    if (mode === "sync") for (const slug of restoreDataset(db)) touched.add(slug);
    for (const [slug, feature, ref] of edits) {
      // A slug can point at another element after a dataset update (issue #585): the edit
      // must not overwrite or delete it. Pushed creations have their real id by now.
      const current = db.selectValue("SELECT osm_ref FROM elements WHERE slug = ?", [slug]);
      if (mode === "sync" && current != null && current !== ref) continue;
      writeElement(db, slug, feature);
      touched.add(slug);
      if (mode === "accept") db.exec({ sql: "DELETE FROM local_edits WHERE slug = ?", bind: [slug] });
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return [...touched];
}

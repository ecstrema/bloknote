import { AtUriString } from "@atproto/lex";
import { BasicOsmType, TickRecord, SpaceRecordEntry } from "@bloknote/common";
import type { SQLQueryBindings } from "bun:sqlite";
import z from "zod";

import {
  createOsmStatements,
  getCreatedAt,
} from "./helpers/create-osm-statements";
import { db } from "../../database/client";
import { selectTicksSchema } from "../../database/schema";

export type StoredTick = SpaceRecordEntry<TickRecord>;
export type Tick = z.infer<typeof selectTicksSchema>;

type TickRow = Omit<Tick, "ascent_info" | "location_hint"> & {
  ascent_info: string | null;
  location_hint: string | null;
};

const additionalColumns = [
  "outcome",
  "send_style",
  "attempt_style",
  "hangs",
  "ascent_info",
  "comment",
  "name",
  "grade",
  "location_hint",
  "climbed_at",
] as const;

const {
  upsert: upsertStatement,
  list: listStatement,
  remove: removeStatement,
} = createOsmStatements("ticks", additionalColumns);

export function upsert(entry: StoredTick & { author: string }): void {
  const { uri, cid, author, value } = entry;

  upsertStatement({
    uri,
    cid,
    author,
    osm_type: value.subject?.type ?? null,
    osm_id: value.subject?.id ?? null,
    created_at: getCreatedAt(uri as AtUriString),

    outcome: value.outcome ?? null,
    send_style: value.sendStyle ?? null,
    attempt_style: value.attemptStyle ?? null,
    hangs: value.hangs ?? null,
    ascent_info:
      value.ascentInfo == null ? null : JSON.stringify(value.ascentInfo),
    comment: value.comment ?? null,
    name: value.name ?? null,
    grade: value.grade ?? null,
    location_hint:
      value.locationHint == null ? null : JSON.stringify(value.locationHint),
    climbed_at: value.climbedAt ?? null,
  });
}

export function remove(uri: AtUriString) {
  removeStatement.run(uri);
}

function toTick({ ascent_info, location_hint, ...tick }: TickRow): Tick {
  return {
    ...tick,
    ascent_info: ascent_info ? JSON.parse(ascent_info) : null,
    location_hint: location_hint ? JSON.parse(location_hint) : null,
  };
}

export function list(osm_type: BasicOsmType, osm_id: number) {
  const rows = listStatement.all(osm_type, osm_id) as TickRow[];
  return rows.map(toTick);
}

/** At most 500 subjects per batch: one crag holds a few hundred routes at the very most */
const MAX_BATCH_SUBJECTS = 500;

/** Ticks of several OSM subjects at once (issue #574): the activity tab of an area aggregates
 * the ticks of its member routes with a single request instead of one per route. */
export function listBySubjects(subjects: { osm_type: BasicOsmType; osm_id: number }[]): Tick[] {
  if (subjects.length === 0) return [];
  const usable = subjects.slice(0, MAX_BATCH_SUBJECTS);
  const where = usable.map(() => "(osm_type = ? AND osm_id = ?)").join(" OR ");
  const values = usable.flatMap(({ osm_type, osm_id }) => [osm_type, osm_id]);
  const selectedColumns = ["uri", "cid", "author", "created_at", ...additionalColumns].join(", ");
  const rows = db
    .prepare(`SELECT ${selectedColumns} FROM ticks WHERE ${where}`)
    .all(...values) as TickRow[];
  return rows.map(toTick);
}

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;

export interface TickPage {
  ticks: Tick[];
  next_cursor: string | null;
}

function encodeCursor(row: TickRow): string {
  return Buffer.from(JSON.stringify([row.created_at, row.uri]), "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { created_at: string; uri: string } | undefined {
  try {
    const [created_at, uri] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as [
      string,
      string,
    ];
    if (typeof created_at !== "string" || typeof uri !== "string") return undefined;
    return { created_at, uri };
  } catch {
    return undefined;
  }
}

/**
 * One page of the ticks of several OSM subjects (issue #608), in the `filter[element]` API
 * convention: `GET /v1/ticks?filter[element]=n1637484,w16373838`. Ticks are ordered from the most
 * recent, and `next_cursor` follows the (created_at, uri) of the last returned tick, so a page
 * break between two ticks sharing the same timestamp cannot skip or repeat one.
 */
export function listBySubjectsPage(
  subjects: { osm_type: BasicOsmType; osm_id: number }[],
  { cursor, limit = DEFAULT_PAGE_SIZE }: { cursor?: string; limit?: number } = {},
): TickPage {
  const usable = subjects.slice(0, MAX_BATCH_SUBJECTS);
  if (usable.length === 0) return { ticks: [], next_cursor: null };
  const size = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
  const selectedColumns = ["uri", "cid", "author", "created_at", ...additionalColumns].join(", ");
  const where = usable.map(() => "(osm_type = ? AND osm_id = ?)").join(" OR ");
  const values: SQLQueryBindings[] = usable.flatMap(({ osm_type, osm_id }) => [osm_type, osm_id]);
  let sql = `SELECT ${selectedColumns} FROM ticks WHERE (${where})`;
  // An invalid cursor simply restarts from the first page
  const decoded = cursor ? decodeCursor(cursor) : undefined;
  if (decoded) {
    sql += " AND (created_at < ? OR (created_at = ? AND uri < ?))";
    values.push(decoded.created_at, decoded.created_at, decoded.uri);
  }
  sql += " ORDER BY created_at DESC, uri DESC LIMIT ?";
  values.push(size + 1);
  const rows = db.prepare(sql).all(...values) as TickRow[];
  const hasMore = rows.length > size;
  const page = hasMore ? rows.slice(0, size) : rows;
  return {
    ticks: page.map(toTick),
    next_cursor: hasMore && page.length > 0 ? encodeCursor(page.at(-1)!) : null,
  };
}

import { AtUriString } from "@atproto/lex";
import { BasicOsmType, RatingRecord, SpaceRecordEntry } from "@bloknote/common";
import z from "zod";

import { db } from "../../database/client";

import {
  createOsmStatements,
  getCreatedAt,
} from "./helpers/create-osm-statements.ts";
import { selectRatingsSchema } from "../../database/schema.ts";

export type StoredRating = SpaceRecordEntry<RatingRecord>;
type Rating = z.infer<typeof selectRatingsSchema>;

const additionalColumns = ["rating"] as const;

const { upsert: upsertStatement, remove: removeStatement } =
  createOsmStatements("ratings", additionalColumns);

const getEffectiveRatingsStatement = db.prepare(`
  WITH ranked_ratings AS (
    SELECT
      *,
      ROW_NUMBER() OVER (
        PARTITION BY author
        ORDER BY created_at DESC, uri DESC
      ) AS position
    FROM ratings
    WHERE osm_type = ? AND osm_id = ?
  )
  SELECT uri, cid, author, rating, created_at, indexed_at
  FROM ranked_ratings
  WHERE position = 1
  ORDER BY created_at DESC, uri DESC
`);

export function upsert(entry: StoredRating & { author: string }): void {
  const { uri, cid, author, value } = entry;

  upsertStatement({
    uri,
    cid,
    author,
    osm_type: value.subject.type,
    osm_id: value.subject.id,
    rating: value.rating,
    created_at: getCreatedAt(uri as AtUriString),
  });
}

export function remove(uri: AtUriString): void {
  removeStatement.run(uri);
}

export function list(osm_type: BasicOsmType, osm_id: number) {
  return getEffectiveRatingsStatement.all(osm_type, osm_id) as Rating[];
}

import { AtUriString } from "@atproto/lex";
import {
  BasicOsmType,
  CommentRecord,
  SpaceRecordEntry,
} from "@bloknote/common";
import z from "zod";

import {
  createOsmStatements,
  getCreatedAt,
} from "./helpers/create-osm-statements";
import { db } from "../../database/client";
import { selectCommentsSchema } from "../../database/schema";

export type StoredComment = SpaceRecordEntry<CommentRecord>;
type Comment = z.infer<typeof selectCommentsSchema>;

const additionalColumns = ["text"] as const;

const {
  upsert: upsertStatement,
  remove: removeStatement,
} = createOsmStatements("comments", additionalColumns);

// Moderated comments (issue #447) never come back: individually hidden ones, and everything
// written by a hidden author
const listStatement = db.prepare(`
  SELECT uri, cid, author, text, created_at
  FROM comments
  WHERE osm_type = ? AND osm_id = ?
    AND uri NOT IN (SELECT uri FROM hidden_comments)
    AND author NOT IN (SELECT did FROM hidden_authors)
`);

export function upsert(entry: StoredComment & { author: string }): void {
  const { uri, cid, author, value } = entry;

  upsertStatement({
    uri,
    cid,
    author,
    osm_type: value.subject.type,
    osm_id: value.subject.id,
    text: value.text,
    created_at: getCreatedAt(uri as AtUriString),
  });
}

export function remove(uri: AtUriString) {
  removeStatement.run(uri);
}

export function list(osm_type: BasicOsmType, osm_id: number) {
  return listStatement.all(osm_type, osm_id) as Comment[];
}

const byUriStatement = db.prepare(`
  SELECT uri, cid, author, text, osm_type, osm_id, created_at
  FROM comments
  WHERE uri = ?
`);

/** The stored comment of an at-uri, with its OSM element: resolves the snapshot stored with a
 * report (issue #688). Undefined when the comment was never indexed or was deleted. */
export function getByUri(uri: string) {
  return byUriStatement.get(uri) as
    | (Comment & { osm_type: BasicOsmType; osm_id: number })
    | undefined;
}

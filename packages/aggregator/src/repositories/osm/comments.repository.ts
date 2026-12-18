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
import { selectCommentsSchema } from "../../database/schema";

export type StoredComment = SpaceRecordEntry<CommentRecord>;
type Comment = z.infer<typeof selectCommentsSchema>;

const additionalColumns = ["text"] as const;

const {
  upsert: upsertStatement,
  list: listStatement,
  remove: removeStatement,
} = createOsmStatements("comments", additionalColumns);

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

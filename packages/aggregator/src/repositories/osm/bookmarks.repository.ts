import type { AtUriString } from "@atproto/lex";
import {
  BasicOsmType,
  StarRecord as BookmarkRecord,
  SpaceRecordEntry,
} from "@bloknote/common";
import z from "zod";

import {
  createOsmStatements,
  getCreatedAt,
} from "./helpers/create-osm-statements";
import { selectBookmarksSchema } from "../../database/schema";

export type StoredBookmark = SpaceRecordEntry<BookmarkRecord>;
type Bookmark = z.infer<typeof selectBookmarksSchema>;

const {
  upsert: upsertStatement,
  list: listStatement,
  remove: removeStatement,
} = createOsmStatements("bookmarks");

export function upsert(entry: StoredBookmark & { author: string }): void {
  const { uri, cid, author, value } = entry;

  upsertStatement({
    uri,
    cid,
    author,
    osm_type: value.subject.type,
    osm_id: value.subject.id,
    created_at: getCreatedAt(uri as AtUriString),
  });
}

export function remove(uri: AtUriString) {
  removeStatement.run(uri);
}

export function list(osm_type: BasicOsmType, osm_id: number) {
  return listStatement.all(osm_type, osm_id) as Bookmark[];
}

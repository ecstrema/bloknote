import { db } from "../../database/client";

/** The subset of the given DIDs that authored at least one indexed Bloknote record (issue #596).
 * Every osm table carries the author DID, so the lookup is a plain union — no extra state to
 * maintain on ingestion. */
export function existingAuthors(dids: string[]): string[] {
  if (dids.length === 0) return [];
  const placeholders = dids.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT DISTINCT author FROM (
        SELECT author FROM comments
        UNION SELECT author FROM ratings
        UNION SELECT author FROM bookmarks
        UNION SELECT author FROM ticks
      ) WHERE author IN (${placeholders})`,
    )
    .all(...dids) as { author: string }[];
  return rows.map((row) => row.author);
}

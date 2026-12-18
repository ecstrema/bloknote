import { db } from "../../database/client";

const hideCommentStatement = db.prepare(
  "INSERT INTO hidden_comments (uri) VALUES (?) ON CONFLICT(uri) DO NOTHING",
);
const unhideCommentStatement = db.prepare("DELETE FROM hidden_comments WHERE uri = ?");
const hideAuthorStatement = db.prepare(
  "INSERT INTO hidden_authors (did) VALUES (?) ON CONFLICT(did) DO NOTHING",
);
const unhideAuthorStatement = db.prepare("DELETE FROM hidden_authors WHERE did = ?");
const listHiddenCommentsStatement = db.prepare(
  "SELECT uri, hidden_at FROM hidden_comments ORDER BY hidden_at DESC",
);
const listHiddenAuthorsStatement = db.prepare(
  "SELECT did, hidden_at FROM hidden_authors ORDER BY hidden_at DESC",
);

/** Moderation of the comments (issue #447): hidden comments, and everything written by a hidden
 * author, are excluded from the public comments API and from the comment counts. */

export function hideComment(uri: string): void {
  hideCommentStatement.run(uri);
}

export function unhideComment(uri: string): void {
  unhideCommentStatement.run(uri);
}

export function hideAuthor(did: string): void {
  hideAuthorStatement.run(did);
}

export function unhideAuthor(did: string): void {
  unhideAuthorStatement.run(did);
}

export function listHiddenComments(): { uri: string; hidden_at: string }[] {
  return listHiddenCommentsStatement.all() as { uri: string; hidden_at: string }[];
}

export function listHiddenAuthors(): { did: string; hidden_at: string }[] {
  return listHiddenAuthorsStatement.all() as { did: string; hidden_at: string }[];
}

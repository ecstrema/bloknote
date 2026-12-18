import { db } from "../../database/client";
import type { BasicOsmType } from "@bloknote/common";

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

// Reports of community comments (issue #688). The insertion is a no-op when the same reporter
// (or an anonymous one, keyed by the empty DID) already has a pending report for the same
// comment: the admin queue would only fill up with duplicates. Resolved reports do not count,
// so a dismissed comment can be reported again.
const createReportStatement = db.prepare(`
  INSERT INTO comment_reports (uri, author, text, osm_type, osm_id, reporter, reason)
  SELECT $uri, $author, $text, $osm_type, $osm_id, $reporter, $reason
  WHERE NOT EXISTS (
    SELECT 1 FROM comment_reports
    WHERE uri = $uri AND COALESCE(reporter, '') = COALESCE($reporter, '')
      AND resolved_at IS NULL
  )
`);
const listPendingReportsStatement = db.prepare(`
  SELECT id, uri, author, text, osm_type, osm_id, reporter, reason, created_at
  FROM comment_reports
  WHERE resolved_at IS NULL
  ORDER BY created_at DESC
`);
const resolveReportStatement = db.prepare(`
  UPDATE comment_reports
  SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = ? AND resolved_at IS NULL
`);
// Hiding a comment or an author (issue #447) already handled the pending reports about them
const resolveReportsOfCommentStatement = db.prepare(`
  UPDATE comment_reports
  SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE uri = ? AND resolved_at IS NULL
`);
const resolveReportsOfAuthorStatement = db.prepare(`
  UPDATE comment_reports
  SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE author = ? AND resolved_at IS NULL
`);

export interface CommentReport {
  id: number;
  uri: string;
  author: string;
  text: string;
  osm_type: BasicOsmType;
  osm_id: number;
  reporter: string | null;
  reason: string | null;
  created_at: string;
}

/** Moderation of the comments (issue #447): hidden comments, and everything written by a hidden
 * author, are excluded from the public comments API and from the comment counts. In-app reports
 * (issue #688) feed the admin moderation queue. */

export function hideComment(uri: string): void {
  hideCommentStatement.run(uri);
  resolveReportsOfCommentStatement.run(uri);
}

export function unhideComment(uri: string): void {
  unhideCommentStatement.run(uri);
}

export function hideAuthor(did: string): void {
  hideAuthorStatement.run(did);
  resolveReportsOfAuthorStatement.run(did);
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

export function createReport(report: {
  uri: string;
  author: string;
  text: string;
  osm_type: BasicOsmType;
  osm_id: number;
  reporter: string | null;
  reason: string | null;
}): void {
  createReportStatement.run(report);
}

export function listPendingReports(): CommentReport[] {
  return listPendingReportsStatement.all() as CommentReport[];
}

/** Dismisses a report without acting on it, returns whether a pending report was found */
export function resolveReport(id: number): boolean {
  return resolveReportStatement.run(id).changes > 0;
}


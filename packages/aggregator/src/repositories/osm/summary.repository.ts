import { BasicOsmType } from "@bloknote/common";

import { db } from "../../database/client";

const getSummaryStatement = db.prepare(`
  WITH
    ranked_ratings AS (
      SELECT
        rating,
        author,
        ROW_NUMBER() OVER (
          PARTITION BY author
          ORDER BY created_at DESC, uri DESC
        ) AS position
      FROM ratings
      WHERE osm_type = ? AND osm_id = ?
    ),
    effective_ratings AS (
      SELECT rating, author
      FROM ranked_ratings
      WHERE position = 1
    ),
    rating_stats AS (
      SELECT AVG(rating) AS average, COUNT(*) AS count
      FROM effective_ratings
    ),
    bookmark_stats AS (
      SELECT COUNT(*) AS count
      FROM bookmarks
      WHERE osm_type = ? AND osm_id = ?
    ),
    comment_stats AS (
      SELECT COUNT(*) AS count
      FROM comments
      WHERE osm_type = ? AND osm_id = ?
        AND uri NOT IN (SELECT uri FROM hidden_comments)
        AND author NOT IN (SELECT did FROM hidden_authors)
    ),
    tick_stats AS (
      SELECT COUNT(*) AS count
      FROM ticks
      WHERE osm_type = ? AND osm_id = ?
    )
  SELECT
    rating_stats.average AS ratings_average,
    rating_stats.count AS ratings_count,
    bookmark_stats.count AS bookmarks_count,
    comment_stats.count AS comments_count,
    tick_stats.count AS ticks_count
  FROM rating_stats, bookmark_stats, comment_stats, tick_stats;
`);

interface SummaryResult {
  ratings_average: number;
  ratings_count: number;
  bookmarks_count: number;
  comments_count: number;
  ticks_count: number;
}

export function getSummary(osm_type: BasicOsmType, osm_id: number) {
  const params = [
    osm_type,
    osm_id, // ratings
    osm_type,
    osm_id, // bookmarks
    osm_type,
    osm_id, // comments
    osm_type,
    osm_id, // ticks
  ];

  return getSummaryStatement.get(...params) as SummaryResult;
}

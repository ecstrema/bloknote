CREATE TABLE IF NOT EXISTS comment_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,

  -- Snapshot of the reported comment: the admin queue must stay readable even when the comment
  -- is edited or deleted on the Atmosphere record afterwards (issue #688)
  uri TEXT NOT NULL,
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  osm_type TEXT NOT NULL
    CHECK (osm_type IN ('node', 'way', 'relation')),
  osm_id INTEGER NOT NULL,

  -- Bluesky DID of the reporter when known, NULL for anonymous reports
  reporter TEXT,
  reason TEXT,

  created_at TEXT NOT NULL DEFAULT (
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  ),
  -- NULL while the report is pending, set when it is dismissed or acted upon
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_comment_reports_pending
  ON comment_reports (resolved_at, created_at);

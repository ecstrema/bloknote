CREATE TABLE IF NOT EXISTS hidden_comments (
  uri TEXT PRIMARY KEY,
  hidden_at TEXT NOT NULL DEFAULT (
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  )
);

CREATE TABLE IF NOT EXISTS hidden_authors (
  did TEXT PRIMARY KEY,
  hidden_at TEXT NOT NULL DEFAULT (
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  )
);

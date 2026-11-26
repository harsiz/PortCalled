-- one row per source + a 'board' row with the merged result. only the cron (or a cold start) writes here
CREATE TABLE tracker (
  id TEXT PRIMARY KEY,
  data TEXT,
  fetchedAt INTEGER NOT NULL DEFAULT 0,
  triedAt INTEGER NOT NULL DEFAULT 0
);

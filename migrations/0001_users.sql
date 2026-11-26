CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL,
  providerId TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  points INTEGER NOT NULL DEFAULT 1000 CHECK (points >= 0),
  isAdmin INTEGER NOT NULL DEFAULT 0,
  banned INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL,
  lastClaimAt INTEGER,
  UNIQUE (provider, providerId)
);
CREATE INDEX usersRank ON users (banned, points DESC);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  userId INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  expiresAt INTEGER NOT NULL
);
CREATE INDEX sessionsUser ON sessions (userId);

-- hashed ip per day, only used to cap new accounts. cleared after 2 days
CREATE TABLE signups (
  hash TEXT NOT NULL,
  day INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hash, day)
);

CREATE TABLE ledger (
  id INTEGER PRIMARY KEY,
  userId INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  createdAt INTEGER NOT NULL
);
CREATE INDEX ledgerUser ON ledger (userId, id DESC);

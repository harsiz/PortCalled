CREATE TABLE bets (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  descr TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'resolved', 'cancelled')),
  b REAL NOT NULL,
  closesAt INTEGER NOT NULL,
  winner INTEGER,
  volume INTEGER NOT NULL DEFAULT 0,
  -- bumped on every trade. trades set it to -1 if it changed under them, the CHECK then kills the whole batch
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  createdAt INTEGER NOT NULL,
  resolvedAt INTEGER
);
CREATE INDEX betsStatus ON bets (status, volume DESC);

CREATE TABLE outcomes (
  id INTEGER PRIMARY KEY,
  betId INTEGER NOT NULL REFERENCES bets (id),
  label TEXT NOT NULL,
  q REAL NOT NULL DEFAULT 0,
  pos INTEGER NOT NULL
);
CREATE INDEX outcomesBet ON outcomes (betId, pos);

CREATE TABLE positions (
  userId INTEGER NOT NULL,
  outcomeId INTEGER NOT NULL,
  betId INTEGER NOT NULL,
  shares REAL NOT NULL DEFAULT 0 CHECK (shares > -0.000001),
  spent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (userId, outcomeId)
);
CREATE INDEX positionsOutcome ON positions (outcomeId);
CREATE INDEX positionsBet ON positions (betId);

CREATE TABLE trades (
  id INTEGER PRIMARY KEY,
  userId INTEGER NOT NULL,
  betId INTEGER NOT NULL,
  outcomeId INTEGER NOT NULL,
  shares REAL NOT NULL,
  points INTEGER NOT NULL,
  createdAt INTEGER NOT NULL
);
CREATE INDEX tradesUser ON trades (userId, id DESC);

-- price snapshot after every trade, json array in outcome order. feeds the chart
CREATE TABLE history (
  betId INTEGER NOT NULL,
  at INTEGER NOT NULL,
  p TEXT NOT NULL
);
CREATE INDEX historyBet ON history (betId, at);

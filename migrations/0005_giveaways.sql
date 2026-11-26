CREATE TABLE giveaways (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  prize INTEGER NOT NULL,
  winners INTEGER NOT NULL,
  endsAt INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'drawn')),
  createdAt INTEGER NOT NULL,
  drawnAt INTEGER
);

CREATE TABLE entries (
  giveawayId INTEGER NOT NULL,
  userId INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  won INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (giveawayId, userId)
);
CREATE INDEX entriesWon ON entries (giveawayId, won);

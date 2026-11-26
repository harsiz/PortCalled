CREATE TABLE comments (
  id INTEGER PRIMARY KEY,
  betId INTEGER NOT NULL,
  userId INTEGER NOT NULL,
  body TEXT NOT NULL,
  likes INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL
);
CREATE INDEX commentsBet ON comments (betId, id DESC);

CREATE TABLE likes (
  commentId INTEGER NOT NULL,
  userId INTEGER NOT NULL,
  PRIMARY KEY (commentId, userId)
);

-- extra blocked words the admin adds on top of the builtin list
CREATE TABLE badWords (
  word TEXT PRIMARY KEY,
  addedAt INTEGER NOT NULL
);

ALTER TABLE users ADD COLUMN lastCommentAt INTEGER;

CREATE TABLE ss_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  picture TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE ss_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES ss_users(id)
);

CREATE TABLE ss_polls (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  start_utc TEXT NOT NULL,
  end_utc TEXT NOT NULL,
  slot_minutes INTEGER NOT NULL,
  timezone TEXT NOT NULL,
  recur_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (owner_id) REFERENCES ss_users(id)
);

CREATE TABLE ss_slots (
  poll_id TEXT NOT NULL,
  start_utc TEXT NOT NULL,
  PRIMARY KEY (poll_id, start_utc),
  FOREIGN KEY (poll_id) REFERENCES ss_polls(id)
);

CREATE TABLE ss_votes (
  poll_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  start_utc TEXT NOT NULL,
  PRIMARY KEY (poll_id, user_id, start_utc),
  FOREIGN KEY (poll_id) REFERENCES ss_polls(id),
  FOREIGN KEY (user_id) REFERENCES ss_users(id)
);

CREATE INDEX ss_sessions_user ON ss_sessions (user_id);
CREATE INDEX ss_sessions_exp ON ss_sessions (expires_at);
CREATE INDEX ss_polls_owner ON ss_polls (owner_id);
CREATE INDEX ss_votes_poll ON ss_votes (poll_id);

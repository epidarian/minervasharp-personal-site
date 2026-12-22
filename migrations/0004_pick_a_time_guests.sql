ALTER TABLE ss_users ADD COLUMN pretend INTEGER NOT NULL DEFAULT 0;

CREATE TABLE ss_poll_guests (
  poll_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (poll_id, user_id),
  FOREIGN KEY (poll_id) REFERENCES ss_polls(id),
  FOREIGN KEY (user_id) REFERENCES ss_users(id)
);

CREATE INDEX ss_poll_guests_user ON ss_poll_guests (user_id);

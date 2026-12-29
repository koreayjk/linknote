CREATE TABLE IF NOT EXISTS login_challenges (
  email_hash TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed INTEGER NOT NULL DEFAULT 0
);

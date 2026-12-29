CREATE TABLE IF NOT EXISTS signup_invites (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  max_uses INTEGER NOT NULL CHECK (max_uses BETWEEN 1 AND 100),
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS app_members (
  email TEXT PRIMARY KEY,
  invite_id TEXT NOT NULL REFERENCES signup_invites(id),
  joined_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_members_invite ON app_members(invite_id);

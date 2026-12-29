CREATE TABLE IF NOT EXISTS member_suspensions (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  suspended_at INTEGER NOT NULL
);

-- Groups, invite links, and folder-level group ACLs for scalable team sharing

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_groups_space ON groups(space_id);

CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS invite_links (
  code TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  group_id TEXT,
  role TEXT NOT NULL,
  created_by TEXT NOT NULL,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invite_links_space ON invite_links(space_id);

CREATE TABLE IF NOT EXISTS folder_group_permissions (
  space_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  role TEXT NOT NULL,
  PRIMARY KEY (space_id, folder_id, group_id)
);

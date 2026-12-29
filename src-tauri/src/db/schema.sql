PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY NOT NULL,
    file_path TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_title ON notes(title);

-- Search normalizes Unicode, but the editor needs the original body verbatim.
CREATE TABLE IF NOT EXISTS note_bodies (
    note_id TEXT PRIMARY KEY NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    body TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    note_id UNINDEXED,
    title,
    body,
    ocr_text,
    tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS note_links (
    source_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    target_text TEXT NOT NULL,
    target_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
    PRIMARY KEY (source_note_id, position)
);
CREATE INDEX IF NOT EXISTS backlinks ON note_links(target_note_id);

CREATE TABLE IF NOT EXISTS note_metadata (
    note_id TEXT PRIMARY KEY NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    file_path TEXT UNIQUE NOT NULL,
    folder_path TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT '대기',
    due_date TEXT,
    assignee TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_note_metadata_folder ON note_metadata(folder_path);
CREATE INDEX IF NOT EXISTS idx_note_metadata_status ON note_metadata(status);
CREATE INDEX IF NOT EXISTS idx_note_metadata_due ON note_metadata(due_date);

CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY NOT NULL,
    note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
    rel_path TEXT UNIQUE NOT NULL,
    folder_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    ocr_status TEXT NOT NULL DEFAULT 'pending',
    ocr_text TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_folder ON attachments(folder_path);
CREATE INDEX IF NOT EXISTS idx_attachments_sha ON attachments(sha256);
CREATE INDEX IF NOT EXISTS idx_attachments_note ON attachments(note_id);

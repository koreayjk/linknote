use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};

use crate::vault::frontmatter::{normalize_nfc, Frontmatter};
use crate::vault::{
    BacklinkItem, NoteDocument, NoteMeta, NoteMetadataRecord, SearchResult, YjsPersistedState,
};

pub const SCHEMA_SQL: &str = include_str!("schema.sql");
const SCHEMA_VERSION: i64 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WikiLink {
    pub position: i64,
    pub target_text: String,
}

pub fn init_index_db(db_path: &str) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open(db_path)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.execute_batch("PRAGMA journal_mode = WAL;")?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;

    let current_version: i64 =
        conn.query_row("PRAGMA user_version;", [], |row| row.get(0))?;
    if current_version < SCHEMA_VERSION {
        conn.execute_batch(
            "DROP TABLE IF EXISTS attachments;
             DROP TABLE IF EXISTS note_metadata;
             DROP TABLE IF EXISTS note_links;
             DROP TABLE IF EXISTS notes_fts;
             DROP TABLE IF EXISTS notes;",
        )?;
        conn.execute_batch(SCHEMA_SQL)?;
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))?;
    } else {
        conn.execute_batch(SCHEMA_SQL)?;
    }

    Ok(conn)
}

pub fn init_sync_db(db_path: &str) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open(db_path)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.execute_batch("PRAGMA journal_mode = WAL;")?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS yjs_states (
            note_id TEXT PRIMARY KEY NOT NULL,
            state_blob BLOB NOT NULL,
            last_exported_hash TEXT,
            updated_at INTEGER NOT NULL
        );",
    )?;
    Ok(conn)
}

pub fn load_yjs_state(
    conn: &Connection,
    note_id: &str,
) -> Result<Option<YjsPersistedState>, rusqlite::Error> {
    conn.query_row(
        "SELECT note_id, state_blob, last_exported_hash, updated_at
         FROM yjs_states
         WHERE note_id = ?1",
        params![note_id],
        |row| {
            Ok(YjsPersistedState {
                note_id: row.get(0)?,
                state_blob: row.get(1)?,
                last_exported_hash: row.get(2)?,
                updated_at: row.get(3)?,
            })
        },
    )
    .optional()
}

pub fn save_yjs_state(
    conn: &Connection,
    note_id: &str,
    state_blob: &[u8],
    last_exported_hash: Option<&str>,
    updated_at: i64,
) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO yjs_states (note_id, state_blob, last_exported_hash, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(note_id) DO UPDATE SET
            state_blob = excluded.state_blob,
            last_exported_hash = COALESCE(excluded.last_exported_hash, yjs_states.last_exported_hash),
            updated_at = excluded.updated_at",
        params![note_id, state_blob, last_exported_hash, updated_at],
    )?;
    Ok(())
}

pub fn derive_folder_path(file_path: &str) -> String {
    let normalized = file_path.replace('\\', "/");
    match normalized.rsplit_once('/') {
        Some((dir, _)) => dir.to_string(),
        None => String::new(),
    }
}

/// Extract `[[target]]` and `[[target|alias]]` links from markdown body.
/// Position is the occurrence index, so duplicate links to the same target
/// are preserved as distinct rows.
pub fn extract_wikilinks(body: &str) -> Vec<WikiLink> {
    let mut links = Vec::new();
    let mut cursor = 0usize;

    while let Some(rel_start) = body[cursor..].find("[[") {
        let start = cursor + rel_start;
        let inner_start = start + 2;
        let Some(rel_end) = body[inner_start..].find("]]") else {
            break;
        };
        let end = inner_start + rel_end;
        let inner = &body[inner_start..end];
        if !inner.contains('\n') {
            let target = inner.split('|').next().unwrap_or("").trim();
            if !target.is_empty() {
                links.push(WikiLink {
                    position: links.len() as i64,
                    target_text: normalize_nfc(target),
                });
            }
        }
        cursor = end + 2;
    }

    links
}

pub fn upsert_note(
    conn: &mut Connection,
    meta: &NoteMeta,
    body: &str,
) -> Result<(), rusqlite::Error> {
    upsert_note_with_frontmatter(conn, meta, body, &Frontmatter::default())
}

pub fn upsert_note_with_frontmatter(
    conn: &mut Connection,
    meta: &NoteMeta,
    body: &str,
    fm: &Frontmatter,
) -> Result<(), rusqlite::Error> {
    let tx = conn.transaction()?;
    let prev_identity: Option<(String, String)> = tx
        .query_row(
            "SELECT title, file_path FROM notes WHERE id = ?1",
            params![meta.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let replaced_identity: Option<(String, String)> = tx
        .query_row(
            "SELECT title, file_path FROM notes WHERE file_path = ?1 AND id != ?2",
            params![meta.file_path, meta.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;

    upsert_note_in_tx(&tx, meta, body, fm)?;

    let new_title_norm = normalize_nfc(&meta.title);
    let identity_changed = prev_identity
        .as_ref()
        .map(|(old_t, old_p)| normalize_nfc(old_t) != new_title_norm || old_p != &meta.file_path)
        .unwrap_or(true)
        || replaced_identity.is_some();

    resolve_links_incremental(
        &tx,
        &meta.id,
        &new_title_norm,
        &meta.file_path,
        identity_changed,
        prev_identity.as_ref(),
        replaced_identity.as_ref(),
    )?;
    tx.commit()?;
    Ok(())
}

/// Issue 13 Fix: Single-transaction batch upsert/delete with ONE link resolution at the end.
pub fn upsert_notes_batch(
    conn: &mut Connection,
    upserts: &[(NoteMeta, String, Frontmatter)],
    removed_paths: &[String],
) -> Result<(), rusqlite::Error> {
    if upserts.is_empty() && removed_paths.is_empty() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    for path in removed_paths {
        remove_note_by_path_in_tx(&tx, path)?;
    }
    for (meta, body, fm) in upserts {
        upsert_note_in_tx(&tx, meta, body, fm)?;
    }
    resolve_all_links(&tx)?;
    tx.commit()?;
    Ok(())
}

/// Issue 14 Fix: Uses SQLite UPSERT (`ON CONFLICT(id) DO UPDATE`) so existing note IDs are
/// preserved and `attachments.note_id` (`ON DELETE SET NULL`) is never wiped on read/save/reindex.
/// Also re-links any previously orphaned attachments (`note_id IS NULL`) referenced in Markdown.
fn upsert_note_in_tx(
    tx: &rusqlite::Transaction<'_>,
    meta: &NoteMeta,
    body: &str,
    fm: &Frontmatter,
) -> Result<(), rusqlite::Error> {
    let title = normalize_nfc(&meta.title);
    let normalized_body = normalize_nfc(body);
    let links = extract_wikilinks(body);
    let (status, due_date, assignee, tags) = fm.metadata_props();
    let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());
    let folder_path = derive_folder_path(&meta.file_path);

    // If a DIFFERENT note ID previously held this file_path (e.g. external replacement),
    // preserve its attachment links and clear the conflicting path row before UPSERT.
    let conflicting_id: Option<String> = tx
        .query_row(
            "SELECT id FROM notes WHERE file_path = ?1 AND id != ?2",
            params![meta.file_path, meta.id],
            |row| row.get(0),
        )
        .optional()?;

    let mut migrated_attachment_ids: Vec<String> = Vec::new();
    let mut existing_ocr = String::new();

    if let Some(old_id) = conflicting_id.as_deref() {
        let mut att_ids_stmt = tx.prepare("SELECT id FROM attachments WHERE note_id = ?1")?;
        migrated_attachment_ids = att_ids_stmt
            .query_map(params![old_id], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(att_ids_stmt);

        if let Ok(Some(ocr)) = tx
            .query_row(
                "SELECT ocr_text FROM notes_fts WHERE note_id = ?1",
                params![old_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
        {
            existing_ocr = ocr;
        }
        tx.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![old_id])?;
        tx.execute("DELETE FROM notes WHERE id = ?1", params![old_id])?;
    }

    if existing_ocr.is_empty() {
        if let Ok(Some(ocr)) = tx
            .query_row(
                "SELECT ocr_text FROM notes_fts WHERE note_id = ?1",
                params![meta.id],
                |row| row.get::<_, String>(0),
            )
            .optional()
        {
            existing_ocr = ocr;
        }
    }

    // UPSERT `notes` in-place so `attachments.note_id` FK is NEVER set to NULL!
    tx.execute(
        "INSERT INTO notes (id, file_path, title, content_hash, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
            file_path = excluded.file_path,
            title = excluded.title,
            content_hash = excluded.content_hash,
            updated_at = excluded.updated_at",
        params![
            meta.id,
            meta.file_path,
            title,
            meta.content_hash,
            meta.updated_at
        ],
    )?;

    tx.execute(
        "INSERT INTO note_bodies (note_id, body) VALUES (?1, ?2)
         ON CONFLICT(note_id) DO UPDATE SET body = excluded.body",
        params![meta.id, body],
    )?;

    // Re-attach any attachments migrated from a conflicting old_id at the same file_path.
    for att_id in &migrated_attachment_ids {
        tx.execute(
            "UPDATE attachments SET note_id = ?1 WHERE id = ?2",
            params![meta.id, att_id],
        )?;
    }

    // Issue 14 Fix: Re-link any orphaned attachments (`note_id IS NULL`) referenced in Markdown.
    let relinked = relink_orphaned_attachments_in_tx(tx, &meta.id, &folder_path, body)?;

    // Re-aggregate OCR text from linked attachments if empty or if orphaned attachments were re-linked.
    if existing_ocr.is_empty() || relinked > 0 {
        let mut att_stmt = tx.prepare(
            "SELECT ocr_text FROM attachments WHERE note_id = ?1 AND ocr_text != '' ORDER BY updated_at ASC",
        )?;
        let texts: Vec<String> = att_stmt
            .query_map(params![meta.id], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(att_stmt);
        if !texts.is_empty() {
            existing_ocr = normalize_nfc(&texts.join("\n"));
        }
    }

    tx.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![meta.id])?;
    tx.execute(
        "INSERT INTO notes_fts (note_id, title, body, ocr_text) VALUES (?1, ?2, ?3, ?4)",
        params![meta.id, title, normalized_body, existing_ocr],
    )?;

    tx.execute(
        "INSERT INTO note_metadata (note_id, file_path, folder_path, title, status, due_date, assignee, tags_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(note_id) DO UPDATE SET
            file_path = excluded.file_path,
            folder_path = excluded.folder_path,
            title = excluded.title,
            status = excluded.status,
            due_date = excluded.due_date,
            assignee = excluded.assignee,
            tags_json = excluded.tags_json,
            updated_at = excluded.updated_at",
        params![
            meta.id,
            meta.file_path,
            folder_path,
            title,
            status,
            due_date,
            assignee,
            tags_json,
            meta.updated_at
        ],
    )?;

    tx.execute(
        "DELETE FROM note_links WHERE source_note_id = ?1",
        params![meta.id],
    )?;
    for link in &links {
        tx.execute(
            "INSERT INTO note_links (source_note_id, position, target_text, target_note_id)
             VALUES (?1, ?2, ?3, NULL)",
            params![meta.id, link.position, link.target_text],
        )?;
    }

    Ok(())
}

/// Extracts relative attachment paths referenced by Markdown `![alt](path)`, `[label](path)`,
/// or Obsidian-style `![[path]]` and resolves them against `folder_path`.
pub fn extract_attachment_refs(folder_path: &str, body: &str) -> Vec<String> {
    let mut refs: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    let mut push_ref = |raw: &str| {
        let trimmed = raw
            .trim()
            .trim_matches('<')
            .trim_matches('>')
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim_start_matches("./");
        if trimmed.is_empty()
            || trimmed.starts_with("http://")
            || trimmed.starts_with("https://")
            || trimmed.starts_with("data:")
            || trimmed.starts_with('#')
        {
            return;
        }
        let normalized = normalize_nfc(&trimmed.replace('\\', "/"));
        let candidate = if normalized.starts_with("assets/") && !folder_path.is_empty() {
            format!("{folder_path}/{normalized}")
        } else {
            normalized
        };
        if seen.insert(candidate.clone()) {
            refs.push(candidate);
        }
    };

    // Match Markdown links/images: ](target)
    let mut cursor = 0usize;
    while let Some(rel) = body[cursor..].find("](") {
        let start = cursor + rel + 2;
        if let Some(end_rel) = body[start..].find(')') {
            let inner = &body[start..start + end_rel];
            if !inner.contains('\n') {
                push_ref(inner);
            }
            cursor = start + end_rel + 1;
        } else {
            break;
        }
    }

    // Match Obsidian embeds: ![[target]] or ![[target|alias]]
    cursor = 0;
    while let Some(rel) = body[cursor..].find("![[") {
        let start = cursor + rel + 3;
        if let Some(end_rel) = body[start..].find("]]") {
            let inner = &body[start..start + end_rel];
            if !inner.contains('\n') {
                let target = inner.split('|').next().unwrap_or("").trim();
                push_ref(target);
            }
            cursor = start + end_rel + 2;
        } else {
            break;
        }
    }

    refs
}

fn relink_orphaned_attachments_in_tx(
    tx: &rusqlite::Transaction<'_>,
    note_id: &str,
    folder_path: &str,
    body: &str,
) -> Result<usize, rusqlite::Error> {
    let refs = extract_attachment_refs(folder_path, body);
    let mut relinked = 0usize;
    for rel_path in refs {
        let changed = tx.execute(
            "UPDATE attachments SET note_id = ?1 WHERE note_id IS NULL AND rel_path = ?2",
            params![note_id, rel_path],
        )?;
        relinked += changed;
    }
    Ok(relinked)
}

pub fn refresh_note_ocr_fts(conn: &mut Connection, note_id: &str) -> Result<(), rusqlite::Error> {
    let note_row: Option<(String, String)> = conn
        .query_row(
            "SELECT title, body FROM notes_fts WHERE note_id = ?1",
            params![note_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;

    let Some((title, body)) = note_row else {
        return Ok(());
    };

    let mut att_stmt = conn.prepare(
        "SELECT ocr_text FROM attachments WHERE note_id = ?1 AND ocr_text != '' ORDER BY updated_at ASC",
    )?;
    let texts: Vec<String> = att_stmt
        .query_map(params![note_id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(att_stmt);
    let combined_ocr = normalize_nfc(&texts.join("\n"));

    conn.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![note_id])?;
    conn.execute(
        "INSERT INTO notes_fts (note_id, title, body, ocr_text) VALUES (?1, ?2, ?3, ?4)",
        params![note_id, title, body, combined_ocr],
    )?;
    Ok(())
}

fn remove_note_by_path_in_tx(
    tx: &rusqlite::Transaction<'_>,
    file_path: &str,
) -> Result<(), rusqlite::Error> {
    let mut stmt = tx.prepare("SELECT id FROM notes WHERE file_path = ?1")?;
    let ids: Vec<String> = stmt
        .query_map(params![file_path], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    for id in &ids {
        tx.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM notes WHERE id = ?1", params![id])?;
    }
    Ok(())
}

pub fn remove_note_by_path(conn: &mut Connection, file_path: &str) -> Result<(), rusqlite::Error> {
    let tx = conn.transaction()?;
    remove_note_by_path_in_tx(&tx, file_path)?;
    resolve_all_links(&tx)?;
    tx.commit()?;
    Ok(())
}

pub fn list_notes(conn: &Connection) -> Result<Vec<NoteMeta>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id, file_path, title, content_hash, updated_at
         FROM notes
         ORDER BY file_path ASC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(NoteMeta {
                id: row.get(0)?,
                file_path: row.get(1)?,
                title: row.get(2)?,
                content_hash: row.get(3)?,
                updated_at: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// M-10 Fix: Returns all indexed `NoteDocument`s (metadata + body) in a single SQLite query
/// so startup does not perform N redundant IPC calls and N redundant disk reads.
pub fn list_note_documents(conn: &Connection) -> Result<Vec<NoteDocument>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT n.id, n.file_path, n.title, n.content_hash, n.updated_at, f.body
         FROM notes n
         JOIN note_bodies f ON f.note_id = n.id
         ORDER BY n.file_path ASC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(NoteDocument {
                meta: NoteMeta {
                    id: row.get(0)?,
                    file_path: row.get(1)?,
                    title: row.get(2)?,
                    content_hash: row.get(3)?,
                    updated_at: row.get(4)?,
                },
                content: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn find_note_path_by_id(
    conn: &Connection,
    note_id: &str,
) -> Result<Option<String>, rusqlite::Error> {
    conn.query_row(
        "SELECT file_path FROM notes WHERE id = ?1",
        params![note_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
}

/// M-11 Fix: Incremental link resolution for single-note saves.
/// - Always resolves outgoing links belonging to `source_id`.
/// - Only inspects/updates incoming links from other notes if `source_id` was newly created
///   or its `title` / `file_path` changed.
fn resolve_links_incremental(
    conn: &Connection,
    source_id: &str,
    new_title_norm: &str,
    new_file_path: &str,
    identity_changed: bool,
    prev_identity: Option<&(String, String)>,
    replaced_identity: Option<&(String, String)>,
) -> Result<(), rusqlite::Error> {
    let mut outgoing_stmt = conn.prepare(
        "SELECT position, target_text FROM note_links WHERE source_note_id = ?1",
    )?;
    let outgoing: Vec<(i64, String)> = outgoing_stmt
        .query_map(params![source_id], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(outgoing_stmt);

    if outgoing.is_empty() && !identity_changed {
        return Ok(());
    }

    let mut notes_stmt = conn.prepare("SELECT id, title, file_path FROM notes")?;
    let notes: Vec<(String, String, String)> = notes_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(notes_stmt);

    let mut title_map: HashMap<String, Vec<String>> = HashMap::new();
    let mut path_map: HashMap<String, Vec<String>> = HashMap::new();
    for (id, title, file_path) in &notes {
        title_map
            .entry(normalize_nfc(title).to_lowercase())
            .or_default()
            .push(id.clone());
        path_map
            .entry(normalize_link_target(file_path))
            .or_default()
            .push(id.clone());
    }

    let resolve_target = |target_text: &str| -> Option<String> {
        let normalized = normalize_nfc(target_text.trim());
        let has_path = normalized.contains('/') || normalized.contains('\\');
        if has_path {
            single(&path_map, &normalize_link_target(&normalized))
        } else {
            single(&title_map, &normalized.to_lowercase())
        }
    };

    // 1. Resolve outgoing links of the saved note
    for (position, target_text) in &outgoing {
        let resolved = resolve_target(target_text);
        conn.execute(
            "UPDATE note_links SET target_note_id = ?1
             WHERE source_note_id = ?2 AND position = ?3",
            params![resolved, source_id, position],
        )?;
    }

    if !identity_changed {
        return Ok(());
    }

    // 2. Identity (title/path) changed or note is new: re-resolve ONLY candidate incoming links
    let mut affected_title_keys = std::collections::HashSet::new();
    let mut affected_path_keys = std::collections::HashSet::new();
    affected_title_keys.insert(new_title_norm.to_lowercase());
    affected_path_keys.insert(normalize_link_target(new_file_path));

    if let Some((old_t, old_p)) = prev_identity {
        affected_title_keys.insert(normalize_nfc(old_t).to_lowercase());
        affected_path_keys.insert(normalize_link_target(old_p));
    }
    if let Some((rep_t, rep_p)) = replaced_identity {
        affected_title_keys.insert(normalize_nfc(rep_t).to_lowercase());
        affected_path_keys.insert(normalize_link_target(rep_p));
    }

    let mut links_stmt = conn.prepare(
        "SELECT source_note_id, position, target_text, target_note_id
         FROM note_links
         WHERE source_note_id != ?1",
    )?;
    let other_links: Vec<(String, i64, String, Option<String>)> = links_stmt
        .query_map(params![source_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(links_stmt);

    for (other_source, position, target_text, current_target) in other_links {
        let normalized = normalize_nfc(target_text.trim());
        let has_path = normalized.contains('/') || normalized.contains('\\');
        let is_affected = if has_path {
            affected_path_keys.contains(&normalize_link_target(&normalized))
        } else {
            affected_title_keys.contains(&normalized.to_lowercase())
        };
        if !is_affected && current_target.as_deref() != Some(source_id) {
            continue;
        }
        let next_resolved = resolve_target(&target_text);
        if next_resolved != current_target {
            conn.execute(
                "UPDATE note_links SET target_note_id = ?1
                 WHERE source_note_id = ?2 AND position = ?3",
                params![next_resolved, other_source, position],
            )?;
        }
    }

    Ok(())
}

pub fn resolve_all_links(conn: &Connection) -> Result<(), rusqlite::Error> {
    let mut notes_stmt = conn.prepare("SELECT id, title, file_path FROM notes")?;
    let notes: Vec<(String, String, String)> = notes_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(notes_stmt);

    let mut title_map: HashMap<String, Vec<String>> = HashMap::new();
    let mut path_map: HashMap<String, Vec<String>> = HashMap::new();

    for (id, title, file_path) in &notes {
        let title_key = normalize_nfc(title).to_lowercase();
        title_map.entry(title_key).or_default().push(id.clone());

        let path_key = normalize_link_target(file_path);
        path_map.entry(path_key).or_default().push(id.clone());
    }

    let mut links_stmt =
        conn.prepare("SELECT source_note_id, position, target_text FROM note_links")?;
    let links: Vec<(String, i64, String)> = links_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(links_stmt);

    for (source_id, position, target_text) in links {
        let normalized = normalize_nfc(target_text.trim());
        let key = normalized.to_lowercase();
        let has_path = normalized.contains('/') || normalized.contains('\\');

        let resolved = if has_path {
            let path_key = normalize_link_target(&normalized);
            single(&path_map, &path_key)
        } else {
            single(&title_map, &key)
        };

        conn.execute(
            "UPDATE note_links SET target_note_id = ?1
             WHERE source_note_id = ?2 AND position = ?3",
            params![resolved, source_id, position],
        )?;
    }

    Ok(())
}

fn normalize_link_target(value: &str) -> String {
    let mut s = normalize_nfc(value.trim()).replace('\\', "/");
    let lower = s.to_lowercase();
    if let Some(stripped) = lower.strip_suffix(".md") {
        s = stripped.to_string();
    } else {
        s = lower;
    }
    s.trim_start_matches("./").to_string()
}

fn single(map: &HashMap<String, Vec<String>>, key: &str) -> Option<String> {
    match map.get(key) {
        Some(ids) if ids.len() == 1 => Some(ids[0].clone()),
        _ => None,
    }
}

pub fn count_notes(conn: &Connection) -> Result<usize, rusqlite::Error> {
    conn.query_row("SELECT COUNT(*) FROM notes", [], |row| {
        row.get::<_, i64>(0).map(|v| v as usize)
    })
}

pub fn existing_hash(
    conn: &Connection,
    file_path: &str,
) -> Result<Option<String>, rusqlite::Error> {
    conn.query_row(
        "SELECT content_hash FROM notes JOIN note_bodies ON note_id = notes.id WHERE file_path = ?1",
        params![file_path],
        |row| row.get::<_, String>(0),
    )
    .optional()
}

pub fn all_note_paths(conn: &Connection) -> Result<Vec<String>, rusqlite::Error> {
    let mut stmt = conn.prepare("SELECT file_path FROM notes")?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn list_note_metadata(
    conn: &Connection,
    folder_path: Option<&str>,
) -> Result<Vec<NoteMetadataRecord>, rusqlite::Error> {
    let sql = if folder_path.is_some() {
        "SELECT m.note_id, m.file_path, m.folder_path, m.title, m.status, m.due_date, m.assignee, m.tags_json, m.updated_at, n.content_hash
         FROM note_metadata m
         JOIN notes n ON n.id = m.note_id
         WHERE m.folder_path = ?1
         ORDER BY m.updated_at DESC, m.file_path ASC"
    } else {
        "SELECT m.note_id, m.file_path, m.folder_path, m.title, m.status, m.due_date, m.assignee, m.tags_json, m.updated_at, n.content_hash
         FROM note_metadata m
         JOIN notes n ON n.id = m.note_id
         ORDER BY m.updated_at DESC, m.file_path ASC"
    };

    let mut stmt = conn.prepare(sql)?;
    let mapper = |row: &rusqlite::Row<'_>| -> Result<NoteMetadataRecord, rusqlite::Error> {
        let tags_json: String = row.get(7)?;
        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        Ok(NoteMetadataRecord {
            note_id: row.get(0)?,
            file_path: row.get(1)?,
            folder_path: row.get(2)?,
            title: row.get(3)?,
            status: row.get(4)?,
            due_date: row.get(5)?,
            assignee: row.get(6)?,
            tags,
            updated_at: row.get(8)?,
            content_hash: row.get(9)?,
        })
    };

    let rows = if let Some(fp) = folder_path {
        stmt.query_map(params![fp], mapper)?
            .collect::<Result<Vec<_>, _>>()?
    } else {
        stmt.query_map([], mapper)?
            .collect::<Result<Vec<_>, _>>()?
    };
    Ok(rows)
}

pub fn list_folders(conn: &Connection) -> Result<Vec<String>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT folder_path FROM note_metadata WHERE folder_path != '' ORDER BY folder_path ASC",
    )?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn search_notes(
    conn: &Connection,
    raw_query: &str,
) -> Result<Vec<SearchResult>, rusqlite::Error> {
    search_notes_paginated(conn, raw_query, 50, 0)
}

/// Retain offset pagination for callers without a cursor.
pub fn search_notes_paginated(
    conn: &Connection,
    raw_query: &str,
    limit: usize,
    offset: usize,
) -> Result<Vec<SearchResult>, rusqlite::Error> {
    search_page(conn, raw_query, limit, offset, None)
}

/// Order by a stable title-match bucket, normalized title and unique ID.
/// BM25 scores can change for every record when an unrelated note is added.
pub fn search_page(
    conn: &Connection,
    raw_query: &str,
    limit: usize,
    offset: usize,
    after: Option<&SearchResult>,
) -> Result<Vec<SearchResult>, rusqlite::Error> {
    let query = normalize_nfc(raw_query.trim());
    if query.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let needle = query.to_lowercase();
    let fts = build_trigram_fts_query(&query);
    let predicate = if fts.is_some() {
        "notes_fts MATCH ?2"
    } else {
        "instr(lower(f.title), ?1) OR instr(lower(f.body), ?1) OR instr(lower(f.ocr_text), ?1)"
    };
    let sql = format!(
        "WITH matches AS (
           SELECT f.rowid AS hit, n.id, f.title, n.file_path,
             CASE WHEN lower(f.title) = ?1 THEN 0
                  WHEN instr(lower(f.title), ?1) = 1 THEN 1
                  WHEN instr(lower(f.title), ?1) > 0 THEN 2
                  WHEN ?2 IS NOT NULL THEN 3 ELSE 4 END AS bucket
           FROM notes_fts f JOIN notes n ON n.id = f.note_id
           WHERE {predicate}
         ), page AS MATERIALIZED (
           SELECT * FROM matches
           WHERE (bucket, title, id) > (?3, ?4, ?5)
           ORDER BY bucket, title, id LIMIT ?6 OFFSET ?7
         )
         SELECT p.id, p.title, p.file_path, f.body, f.ocr_text, p.bucket
         FROM page p JOIN notes_fts f ON f.rowid = p.hit
         ORDER BY p.bucket, p.title, p.id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        params![
            needle, fts,
            after.map_or(-1.0, |r| r.rank),
            after.map_or("", |r| r.title.as_str()),
            after.map_or("", |r| r.note_id.as_str()),
            limit, if after.is_some() { 0 } else { offset },
        ],
        |row| {
            let title: String = row.get(1)?;
            let body: String = row.get(3)?;
            let ocr: String = row.get(4)?;
            let snippet = build_snippet(
                &title, &body, &ocr,
                &title.to_lowercase(), &body.to_lowercase(), &ocr.to_lowercase(), &needle,
            );
            Ok(SearchResult {
                note_id: row.get(0)?,
                title,
                file_path: row.get(2)?,
                snippet,
                rank: row.get(5)?,
            })
        },
    )?;
    rows.collect()
}

fn build_trigram_fts_query(query: &str) -> Option<String> {
    let terms: Vec<String> = query
        .split_whitespace()
        .filter(|t| t.chars().count() >= 3)
        .map(|token| format!("\"{}\"", token.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

fn build_snippet(
    title: &str,
    body: &str,
    ocr_text: &str,
    title_lower: &str,
    body_lower: &str,
    ocr_lower: &str,
    needle: &str,
) -> String {
    if let Some(byte_pos) = body_lower.find(needle) {
        return slice_around(body, byte_pos, needle.chars().count());
    }

    if let Some(byte_pos) = ocr_lower.find(needle) {
        let excerpt = slice_around(ocr_text, byte_pos, needle.chars().count());
        return format!("[첨부 OCR] {excerpt}");
    }

    if title_lower.contains(needle) {
        return title.to_string();
    }

    body.chars().take(120).collect()
}

fn slice_around(text: &str, byte_pos: usize, needle_chars: usize) -> String {
    // One source character can expand into multiple lowercase code points.
    // Map the match byte offset back to a source character before slicing.
    let mut remaining = byte_pos;
    let mut char_pos = 0usize;
    for ch in text.chars() {
        let width: usize = ch.to_lowercase().map(char::len_utf8).sum();
        if remaining < width {
            break;
        }
        remaining -= width;
        char_pos += 1;
    }
    let chars: Vec<char> = text.chars().collect();
    let start = char_pos.saturating_sub(40);
    let end = (char_pos + needle_chars + 60).min(chars.len());
    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.extend(&chars[start..end]);
    if end < chars.len() {
        snippet.push('…');
    }
    snippet
}

pub fn get_backlinks(
    conn: &Connection,
    note_id: &str,
) -> Result<Vec<BacklinkItem>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT nl.source_note_id, n.title, n.file_path, nl.target_text, nl.position
         FROM note_links nl
         JOIN notes n ON n.id = nl.source_note_id
         WHERE nl.target_note_id = ?1
         ORDER BY n.file_path ASC, nl.position ASC",
    )?;
    let rows = stmt
        .query_map(params![note_id], |row| {
            Ok(BacklinkItem {
                source_note_id: row.get(0)?,
                source_title: row.get(1)?,
                source_file_path: row.get(2)?,
                target_text: row.get(3)?,
                position: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_duplicate_wikilinks_with_distinct_positions() {
        let body = "[[회의록]] 그리고 [[회의록|별칭]] 그리고 [[폴더/설교]]";
        let links = extract_wikilinks(body);
        assert_eq!(links.len(), 3);
        assert_eq!(links[0].target_text, "회의록");
        assert_eq!(links[1].target_text, "회의록");
        assert_eq!(links[2].target_text, "폴더/설교");
        assert_ne!(links[0].position, links[1].position);
    }

    #[test]
    fn snippet_after_expanding_lowercase_in_body_and_ocr() {
        let text = "İ".repeat(50) + "x";
        let lower = text.to_lowercase();
        let expected = format!("…{}x", "İ".repeat(40));
        assert_eq!(build_snippet("", &text, "", "", &lower, "", "x"), expected);
        assert_eq!(build_snippet("", "", &text, "", "", &lower, "x"), format!("[첨부 OCR] {expected}"));
    }

    #[test]
    fn normalizes_korean_search_text() {
        assert_eq!(normalize_nfc("기도제목"), "기도제목");
    }

    #[test]
    fn search_cursor_handles_ties_and_more_than_500_hits() {
        let conn = init_index_db(":memory:").unwrap();
        conn.execute_batch(
            "WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i < 513)
             INSERT INTO notes SELECT printf('%04d', i), i || '.md', '공통제목', 'h', i FROM nums;
             INSERT INTO notes_fts SELECT id, title, '', '' FROM notes;"
        ).unwrap();
        for query in ["공통", "공통제목"] {
            let first = search_page(&conn, query, 500, 0, None).unwrap();
            assert_eq!(first.len(), 500);
            let next = search_page(&conn, query, 30, 0, first.last()).unwrap();
            assert_eq!(next.len(), 13);
            assert_eq!(next[0].note_id, "0501");
            assert_eq!(next[12].note_id, "0513");
        }
    }
}

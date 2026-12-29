pub mod attachments;
pub mod frontmatter;
pub mod watcher;

use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;
use uuid::Uuid;

use crate::db;
use crate::ocr::worker::{OcrJob, OcrWorker};
use crate::ocr::{default_ocr_provider, OcrProvider};
use attachments::{AttachmentRecord, SaveAttachmentPayload};
use frontmatter::{normalize_nfc, resolve_safe_path, Frontmatter};

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Invalid path: {0}")]
    InvalidPath(String),
    #[error("Path escapes vault root: {0}")]
    PathEscape(String),
    #[error("Note not found: {0}")]
    NotFound(String),
    #[error("Save conflict: {0}")]
    Conflict(String),
    #[error("Invalid UTF-8 in note: {0}")]
    InvalidUtf8(String),
    #[error("Vault mismatch (active={expected}, request={actual})")]
    VaultMismatch { expected: String, actual: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub vault_id: String,
    pub root_path: String,
    pub note_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    pub id: String,
    pub file_path: String,
    pub title: String,
    pub content_hash: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    #[serde(flatten)]
    pub meta: NoteMeta,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub note_id: String,
    pub title: String,
    pub file_path: String,
    pub snippet: String,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacklinkItem {
    pub source_note_id: String,
    pub source_title: String,
    pub source_file_path: String,
    pub target_text: String,
    pub position: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateNotePayload {
    #[serde(default)]
    pub vault_id: Option<String>,
    #[serde(default)]
    pub folder_path: Option<String>,
    pub title: String,
    #[serde(default)]
    pub content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveNotePayload {
    #[serde(default)]
    pub vault_id: Option<String>,
    pub file_path: String,
    #[serde(default)]
    pub title: Option<String>,
    pub content: String,
    pub expected_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YjsPersistedState {
    pub note_id: String,
    pub state_blob: Vec<u8>,
    pub last_exported_hash: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveYjsStatePayload {
    #[serde(default)]
    pub vault_id: Option<String>,
    pub note_id: String,
    pub state_blob: Vec<u8>,
    #[serde(default)]
    pub last_exported_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveNoteResult {
    pub note: NoteMeta,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameNoteResult {
    pub note: NoteMeta,
    pub updated_backlink_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMetadataRecord {
    pub note_id: String,
    pub file_path: String,
    pub folder_path: String,
    pub title: String,
    pub status: String,
    pub due_date: Option<String>,
    pub assignee: Option<String>,
    pub tags: Vec<String>,
    pub updated_at: i64,
    pub content_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPathsResult {
    pub updated: Vec<NoteDocument>,
    pub removed_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertSyncedNotePayload {
    #[serde(default)]
    pub vault_id: Option<String>,
    pub id: String,
    pub file_path: String,
    pub title: String,
    pub content: String,
    pub status: String,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub assignee: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub updated_at: i64,
    #[serde(default)]
    pub expected_hash: Option<String>,
}

/// Distinguishes between an omitted JSON field (`Unchanged`), an explicit
/// `null` (`Clear`), and a provided value (`Set(T)`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum NullablePatch<T> {
    #[default]
    Unchanged,
    Clear,
    Set(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for NullablePatch<T> {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        match Option::<T>::deserialize(deserializer)? {
            Some(v) => Ok(NullablePatch::Set(v)),
            None => Ok(NullablePatch::Clear),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNoteMetadataPayload {
    #[serde(default)]
    pub vault_id: Option<String>,
    pub file_path: String,
    pub title: Option<String>,
    pub status: Option<String>,
    #[serde(default)]
    pub due_date: NullablePatch<String>,
    #[serde(default)]
    pub assignee: NullablePatch<String>,
    pub tags: Option<Vec<String>>,
    pub expected_hash: Option<String>,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn mtime_millis(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(now_millis)
}

pub struct VaultState {
    vault_id: String,
    root: PathBuf,
    db_path: PathBuf,
    conn: Connection,
    sync_conn: Connection,
    ocr_provider: Arc<dyn OcrProvider>,
    ocr_worker: OcrWorker,
}

impl VaultState {
    /// Open a vault, placing its derived SQLite index in the app data dir.
    pub fn open(root: &Path) -> Result<Self, VaultError> {
        let data_dir = default_index_dir();
        Self::open_with_data_dir(root, &data_dir)
    }

    pub fn open_with_data_dir(root: &Path, data_dir: &Path) -> Result<Self, VaultError> {
        let provider = default_ocr_provider(&data_dir.join("bin"));
        Self::open_with_ocr(root, data_dir, provider)
    }

    pub fn open_with_ocr(
        root: &Path,
        data_dir: &Path,
        ocr_provider: Arc<dyn OcrProvider>,
    ) -> Result<Self, VaultError> {
        Self::open_with_ocr_capacity(
            root,
            data_dir,
            ocr_provider,
            crate::ocr::worker::DEFAULT_OCR_QUEUE_CAPACITY,
        )
    }

    pub fn open_with_ocr_capacity(
        root: &Path,
        data_dir: &Path,
        ocr_provider: Arc<dyn OcrProvider>,
        ocr_queue_capacity: usize,
    ) -> Result<Self, VaultError> {
        if !root.exists() {
            return Err(VaultError::InvalidPath(format!(
                "Vault root does not exist: {}",
                root.display()
            )));
        }
        let canonical_root = fs::canonicalize(root)?;
        if !canonical_root.is_dir() {
            return Err(VaultError::InvalidPath(format!(
                "Vault root is not a directory: {}",
                root.display()
            )));
        }

        fs::create_dir_all(data_dir)?;
        let key = sha256_hex(canonical_root.to_string_lossy().as_bytes());
        let vault_id = key[..24].to_string();
        let db_path = data_dir.join(format!("{vault_id}.db"));
        let sync_db_path = data_dir.join(format!("{vault_id}.sync.db"));
        let journal_path = rename_journal_path_for(data_dir, &vault_id);

        // Issue 20 Fix: Recover any interrupted rename operation from its rollback journal
        // before opening/synchronizing the derived SQLite index.
        recover_rename_journal_if_present(&canonical_root, &journal_path)?;

        let conn = db::init_index_db(
            db_path
                .to_str()
                .ok_or_else(|| VaultError::InvalidPath("invalid index database path".into()))?,
        )?;
        let sync_conn = db::init_sync_db(
            sync_db_path
                .to_str()
                .ok_or_else(|| VaultError::InvalidPath("invalid sync database path".into()))?,
        )?;

        let mut state = Self {
            vault_id,
            root: canonical_root,
            db_path,
            conn,
            sync_conn,
            ocr_provider,
            ocr_worker: OcrWorker::start_with_capacity(ocr_queue_capacity),
        };
        state.sync_index()?;
        Ok(state)
    }

    /// Issue 18 Fix: Signals cancellation to active/queued OCR jobs and joins the
    /// worker thread. Called outside `AppState` Mutex locks during Vault switches.
    pub fn shutdown_workers(&mut self) {
        self.ocr_worker.shutdown();
    }

    pub fn vault_id(&self) -> &str {
        &self.vault_id
    }

    pub fn check_vault_id(&self, requested: Option<&str>) -> Result<(), VaultError> {
        if let Some(req) = requested {
            if req != self.vault_id {
                return Err(VaultError::VaultMismatch {
                    expected: self.vault_id.clone(),
                    actual: req.to_string(),
                });
            }
        }
        Ok(())
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn note_count(&self) -> Result<usize, VaultError> {
        Ok(db::count_notes(&self.conn)?)
    }

    /// Issue 13 Fix: Single-transaction batch index synchronization with ONE
    /// link resolution at the end instead of per-note transactions & O(N*(N+E)) link rebuilds.
    pub fn sync_index(&mut self) -> Result<usize, VaultError> {
        let files = frontmatter::collect_markdown_files(&self.root)?;
        let mut seen = HashSet::new();
        let mut to_upsert: Vec<(NoteMeta, String, Frontmatter)> = Vec::new();

        for path in files {
            let rel_path = frontmatter::relative_path(&self.root, &path);
            seen.insert(rel_path.clone());

            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(VaultError::Io(err)),
            };
            let hash = sha256_hex(&bytes);

            if let Some(existing) = db::existing_hash(&self.conn, &rel_path)? {
                if existing == hash {
                    continue;
                }
            }

            let content = match String::from_utf8(bytes) {
                Ok(content) => content,
                Err(_) => continue,
            };
            let updated_at = fs::metadata(&path)
                .map(|m| mtime_millis(&m))
                .unwrap_or_else(|_| now_millis());
            let (meta, body, fm) = meta_from_content(&rel_path, &content, hash, updated_at);
            to_upsert.push((meta, body, fm));
        }

        let indexed_paths = db::all_note_paths(&self.conn)?;
        let to_remove: Vec<String> = indexed_paths
            .into_iter()
            .filter(|path| !seen.contains(path))
            .collect();

        db::upsert_notes_batch(&mut self.conn, &to_upsert, &to_remove)?;
        Ok(seen.len())
    }

    /// Issue 13 Fix: Incrementally updates ONLY the changed relative paths
    /// reported by the file watcher in a single SQLite batch transaction.
    pub fn sync_paths(&mut self, rel_paths: &[String]) -> Result<SyncPathsResult, VaultError> {
        let mut to_upsert: Vec<(NoteMeta, String, Frontmatter)> = Vec::new();
        let mut updated_docs: Vec<NoteDocument> = Vec::new();
        let mut removed_paths: Vec<String> = Vec::new();
        let mut seen_paths: HashSet<String> = HashSet::new();

        for raw_rel in rel_paths {
            let normalized = raw_rel.replace('\\', "/");
            if !normalized.to_ascii_lowercase().ends_with(".md") {
                continue;
            }
            if !seen_paths.insert(normalized.clone()) {
                continue;
            }

            let target = match resolve_safe_path(&self.root, &normalized) {
                Ok(p) => p,
                Err(_) => continue,
            };
            let rel_path = frontmatter::relative_path(&self.root, &target);

            if rel_path.split('/').any(|part| part.starts_with('.')) {
                continue;
            }
            match fs::read(&target) {
                Ok(bytes) => {
                    if !target.is_file() {
                        continue;
                    }
                    let hash = sha256_hex(&bytes);
                    let content = match String::from_utf8(bytes) {
                        Ok(c) => c,
                        Err(_) => continue,
                    };
                    let updated_at = fs::metadata(&target)
                        .map(|m| mtime_millis(&m))
                        .unwrap_or_else(|_| now_millis());
                    let (meta, body, fm) = meta_from_content(&rel_path, &content, hash.clone(), updated_at);

                    let changed = db::existing_hash(&self.conn, &rel_path)?.as_deref() != Some(hash.as_str());
                    if changed {
                        to_upsert.push((meta.clone(), body.clone(), fm));
                    }
                    updated_docs.push(NoteDocument { meta, content: body });
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    if db::existing_hash(&self.conn, &rel_path)?.is_some() {
                        removed_paths.push(rel_path);
                    }
                }
                Err(err) => return Err(VaultError::Io(err)),
            }
        }

        if !to_upsert.is_empty() || !removed_paths.is_empty() {
            db::upsert_notes_batch(&mut self.conn, &to_upsert, &removed_paths)?;
        }

        Ok(SyncPathsResult {
            updated: updated_docs,
            removed_paths,
        })
    }

    pub fn list_notes(&mut self) -> Result<Vec<NoteMeta>, VaultError> {
        Ok(db::list_notes(&self.conn)?)
    }

    pub fn list_note_documents(&mut self) -> Result<Vec<NoteDocument>, VaultError> {
        Ok(db::list_note_documents(&self.conn)?)
    }

    pub fn read_note(&mut self, file_path: &str) -> Result<NoteDocument, VaultError> {
        let target = resolve_safe_path(&self.root, file_path)?;
        let rel_path = frontmatter::relative_path(&self.root, &target);
        let bytes = match fs::read(&target) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Err(VaultError::NotFound(file_path.to_string()))
            }
            Err(err) => return Err(VaultError::Io(err)),
        };
        if !target.is_file() {
            return Err(VaultError::InvalidPath(format!(
                "not a regular note file: {file_path}"
            )));
        }
        let content = String::from_utf8(bytes.clone())
            .map_err(|_| VaultError::InvalidUtf8(file_path.to_string()))?;
        let hash = sha256_hex(&bytes);
        let updated_at = fs::metadata(&target)
            .map(|m| mtime_millis(&m))
            .unwrap_or_else(|_| now_millis());
        let (meta, body, fm) = meta_from_content(&rel_path, &content, hash.clone(), updated_at);

        // Issue 13 & 14 Fix: Only touch SQLite when the note is new or its content hash changed.
        if db::existing_hash(&self.conn, &rel_path)?.as_deref() != Some(hash.as_str()) {
            let _ = db::upsert_note_with_frontmatter(&mut self.conn, &meta, &body, &fm);
        }

        Ok(NoteDocument { meta, content: body })
    }

    pub fn create_note(&mut self, payload: CreateNotePayload) -> Result<NoteDocument, VaultError> {
        self.check_vault_id(payload.vault_id.as_deref())?;

        let raw_title = normalize_nfc(payload.title.trim());
        let base_title = if raw_title.is_empty() {
            "제목 없는 노트".to_string()
        } else {
            raw_title
        };
        let safe_base_stem: String = base_title
            .chars()
            .map(|c| match c {
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
                _ => c,
            })
            .collect();

        let folder_prefix = match payload.folder_path.as_deref() {
            Some(f) if !f.trim().is_empty() => {
                let folder_abs = resolve_safe_path(&self.root, f.trim())?;
                fs::create_dir_all(&folder_abs)?;
                let folder_abs = resolve_safe_path(&self.root, f.trim())?;
                Some(frontmatter::relative_path(&self.root, &folder_abs))
            }
            _ => None,
        };

        for attempt in 1usize..=10_000 {
            let candidate_title = if attempt == 1 {
                base_title.clone()
            } else {
                format!("{base_title} {attempt}")
            };
            let candidate_file = if attempt == 1 {
                format!("{safe_base_stem}.md")
            } else {
                format!("{safe_base_stem} {attempt}.md")
            };
            let rel_path = match &folder_prefix {
                Some(folder) => format!("{folder}/{candidate_file}"),
                None => candidate_file,
            };

            let target = resolve_safe_path(&self.root, &rel_path)?;
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            let target = resolve_safe_path(&self.root, &rel_path)?;

            let id = Uuid::new_v4().to_string();
            let (mut fm, body) = if let Some(raw_initial) = payload.content.as_deref() {
                let split = Frontmatter::split(raw_initial);
                let mut parsed_fm = split.frontmatter;
                let adjusted_body = if attempt > 1 {
                    let old_heading = format!("# {base_title}");
                    if let Some(rest) = split.body.strip_prefix(&old_heading) {
                        format!("# {candidate_title}{rest}")
                    } else {
                        split.body.to_string()
                    }
                } else {
                    split.body.to_string()
                };
                if derive_title(&parsed_fm, &rel_path, &adjusted_body) != candidate_title {
                    parsed_fm.set(
                        "title",
                        &format!("\"{}\"", candidate_title.replace('"', "\\\"")),
                    );
                }
                (parsed_fm, adjusted_body)
            } else {
                (Frontmatter::default(), format!("# {candidate_title}\n\n"))
            };
            fm.set_linknote_id(&id);
            let file_content = fm.render(&body);

            match OpenOptions::new().write(true).create_new(true).open(&target) {
                Ok(mut file) => {
                    if let Err(err) = (|| -> std::io::Result<()> {
                        file.write_all(file_content.as_bytes())?;
                        file.sync_all()?;
                        drop(file);
                        #[cfg(unix)]
                        if let Some(parent) = target.parent() {
                            if let Ok(dir) = File::open(parent) {
                                let _ = dir.sync_all();
                            }
                        }
                        Ok(())
                    })() {
                        let _ = fs::remove_file(&target);
                        return Err(VaultError::Io(err));
                    }

                    let hash = sha256_hex(file_content.as_bytes());
                    let updated_at = now_millis();
                    let meta = NoteMeta {
                        id,
                        file_path: rel_path,
                        title: derive_title(&fm, target.to_string_lossy().as_ref(), &body),
                        content_hash: hash,
                        updated_at,
                    };
                    db::upsert_note_with_frontmatter(&mut self.conn, &meta, &body, &fm)?;
                    return Ok(NoteDocument { meta, content: body });
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(VaultError::Io(err)),
            }
        }

        Err(VaultError::Conflict(format!(
            "unable to allocate unique note name for {base_title}"
        )))
    }

    pub fn save_note(&mut self, payload: SaveNotePayload) -> Result<SaveNoteResult, VaultError> {
        self.check_vault_id(payload.vault_id.as_deref())?;
        let target = resolve_safe_path(&self.root, &payload.file_path)?;
        let rel_path = frontmatter::relative_path(&self.root, &target);

        let existing_bytes = match fs::read(&target) {
            Ok(bytes) => Some(bytes),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(err) => return Err(VaultError::Io(err)),
        };

        if let Some(expected) = payload.expected_hash.as_deref() {
            let current_hash = existing_bytes.as_ref().map(|b| sha256_hex(b));
            if current_hash.as_deref() != Some(expected) {
                if let Some(existing) = existing_bytes.as_ref() {
                    let existing_content = String::from_utf8_lossy(existing).to_string();
                    let updated_at = fs::metadata(&target)
                        .map(|m| mtime_millis(&m))
                        .unwrap_or_else(|_| now_millis());
                    let current_hash = current_hash.unwrap_or_default();
                    let (note, _, _) =
                        meta_from_content(&rel_path, &existing_content, current_hash, updated_at);
                    return Ok(SaveNoteResult {
                        note,
                        conflict: true,
                    });
                }
                return Err(VaultError::Conflict(format!(
                    "note file no longer exists: {}",
                    payload.file_path
                )));
            }
        }

        let existing_content = existing_bytes
            .as_ref()
            .map(|b| String::from_utf8_lossy(b).to_string());
        let existing_split = existing_content.as_deref().map(Frontmatter::split);
        let payload_split = Frontmatter::split(&payload.content);

        let existing_id = existing_split
            .as_ref()
            .and_then(|s| s.frontmatter.linknote_id());
        let payload_id = payload_split.frontmatter.linknote_id();
        let id = existing_id
            .or(payload_id)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        // Start from existing disk frontmatter and MERGE any explicit frontmatter keys
        // so status, due_date, assignee, tags, and custom user YAML are NEVER wiped!
        let mut fm = existing_split
            .as_ref()
            .map(|s| s.frontmatter.clone())
            .unwrap_or_default();
        if payload_split.has_frontmatter {
            fm.merge_from(&payload_split.frontmatter);
        }
        fm.set_linknote_id(&id);

        let body = payload_split.body.to_string();
        if let Some(explicit_title) = payload.title.as_deref() {
            let clean_title = normalize_nfc(explicit_title.trim());
            if !clean_title.is_empty()
                && (fm.get("title").is_some()
                    || derive_title(&fm, &rel_path, &body) != clean_title)
            {
                fm.set(
                    "title",
                    &format!("\"{}\"", clean_title.replace('"', "\\\"")),
                );
            }
        }

        let file_content = fm.render(&body);

        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        // Re-validate after directory creation so a newly resolved path still
        // stays within the vault root.
        let target = resolve_safe_path(&self.root, &rel_path)?;
        atomic_write(&target, &file_content)?;

        let hash = sha256_hex(file_content.as_bytes());
        let updated_at = now_millis();
        let note = NoteMeta {
            id,
            file_path: rel_path.clone(),
            title: derive_title(&fm, &rel_path, &body),
            content_hash: hash,
            updated_at,
        };
        db::upsert_note_with_frontmatter(&mut self.conn, &note, &body, &fm)?;

        Ok(SaveNoteResult {
            note,
            conflict: false,
        })
    }

    pub fn list_note_metadata(
        &self,
        folder_path: Option<&str>,
    ) -> Result<Vec<NoteMetadataRecord>, VaultError> {
        Ok(db::list_note_metadata(&self.conn, folder_path)?)
    }

    pub fn list_folders(&self) -> Result<Vec<String>, VaultError> {
        Ok(db::list_folders(&self.conn)?)
    }

    pub fn update_note_metadata(
        &mut self,
        payload: UpdateNoteMetadataPayload,
    ) -> Result<NoteMetadataRecord, VaultError> {
        self.check_vault_id(payload.vault_id.as_deref())?;
        let target = resolve_safe_path(&self.root, &payload.file_path)?;
        let rel_path = frontmatter::relative_path(&self.root, &target);

        let existing_bytes = fs::read(&target).map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                VaultError::NotFound(payload.file_path.clone())
            } else {
                VaultError::Io(err)
            }
        })?;
        let current_hash = sha256_hex(&existing_bytes);
        if let Some(expected) = payload.expected_hash.as_deref() {
            if current_hash != expected {
                return Err(VaultError::Conflict(format!(
                    "note modified externally: {}",
                    payload.file_path
                )));
            }
        }

        let content = String::from_utf8(existing_bytes)
            .map_err(|_| VaultError::InvalidUtf8(payload.file_path.clone()))?;
        let split = Frontmatter::split(&content);
        let mut fm = split.frontmatter.clone();
        let id = fm
            .linknote_id()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        fm.set_linknote_id(&id);

        if let Some(title) = payload.title.as_deref() {
            let clean = normalize_nfc(title.trim());
            if !clean.is_empty() {
                fm.set("title", &format!("\"{}\"", clean.replace('"', "\\\"")));
            }
        }
        if let Some(status) = payload.status.as_deref() {
            let clean = normalize_nfc(status.trim());
            if !clean.is_empty() {
                fm.set("status", &format!("\"{}\"", clean.replace('"', "\\\"")));
            }
        }
        match &payload.due_date {
            NullablePatch::Unchanged => {}
            NullablePatch::Clear => {
                fm.remove("due_date");
                fm.remove("date");
            }
            NullablePatch::Set(due_date) => {
                let clean = due_date.trim();
                if clean.is_empty() {
                    fm.remove("due_date");
                    fm.remove("date");
                } else {
                    fm.set("due_date", &format!("\"{clean}\""));
                }
            }
        }
        match &payload.assignee {
            NullablePatch::Unchanged => {}
            NullablePatch::Clear => {
                fm.remove("assignee");
            }
            NullablePatch::Set(assignee) => {
                let clean = normalize_nfc(assignee.trim());
                if clean.is_empty() {
                    fm.remove("assignee");
                } else {
                    fm.set("assignee", &format!("\"{}\"", clean.replace('"', "\\\"")));
                }
            }
        }
        if let Some(tags) = payload.tags.as_ref() {
            fm.set_tags(tags);
        }

        let body = split.body.to_string();
        let updated_content = fm.render(&body);
        atomic_write(&target, &updated_content)?;

        let new_hash = sha256_hex(updated_content.as_bytes());
        let updated_at = now_millis();
        let note = NoteMeta {
            id: id.clone(),
            file_path: rel_path.clone(),
            title: derive_title(&fm, &rel_path, &body),
            content_hash: new_hash,
            updated_at,
        };
        db::upsert_note_with_frontmatter(&mut self.conn, &note, &body, &fm)?;

        let (status, due_date, assignee, tags) = fm.metadata_props();
        Ok(NoteMetadataRecord {
            note_id: id,
            file_path: rel_path.clone(),
            folder_path: db::derive_folder_path(&rel_path),
            title: note.title,
            status,
            due_date,
            assignee,
            tags,
            updated_at,
            content_hash: note.content_hash,
        })
    }

    /// Issue 15 Fix: Search queries the SQLite index directly without running a
    /// full-vault disk `sync_index()` on every keystroke.
    pub fn search_notes(&self, query: &str) -> Result<Vec<SearchResult>, VaultError> {
        self.search_notes_paginated(query, 50, 0)
    }

    pub fn search_page(
        &self, query: &str, limit: usize, offset: usize, after: Option<&SearchResult>,
    ) -> Result<Vec<SearchResult>, VaultError> {
        Ok(db::search_page(&self.conn, query, limit, offset, after)?)
    }

    pub fn search_notes_paginated(
        &self,
        query: &str,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<SearchResult>, VaultError> {
        Ok(db::search_notes_paginated(&self.conn, query, limit, offset)?)
    }

    pub fn get_backlinks(&self, note_id: &str) -> Result<Vec<BacklinkItem>, VaultError> {
        Ok(db::get_backlinks(&self.conn, note_id)?)
    }

    pub fn read_attachment_bytes(&self, vault_id: &str, rel_path: &str) -> Result<Vec<u8>, VaultError> {
        self.check_vault_id(Some(vault_id))?;
        let path = resolve_safe_path(&self.root, rel_path)?;
        if path.parent().and_then(Path::file_name).and_then(|s| s.to_str()) != Some("assets")
            || frontmatter::relative_path(&self.root, &path) != rel_path
        {
            return Err(VaultError::InvalidPath(rel_path.into()));
        }
        Ok(fs::read(path)?)
    }

    pub fn save_attachment(
        &mut self,
        payload: SaveAttachmentPayload,
    ) -> Result<AttachmentRecord, VaultError> {
        self.store_attachment(payload, false)
    }

    pub fn store_attachment(
        &mut self,
        payload: SaveAttachmentPayload,
        restore: bool,
    ) -> Result<AttachmentRecord, VaultError> {
        self.check_vault_id(payload.vault_id.as_deref())?;
        let (mut record, abs_target, supports_ocr) =
            attachments::save_attachment_to_folder(&self.root, &mut self.conn, payload, restore)?;
        if supports_ocr {
            let accepted = self.ocr_worker.enqueue(OcrJob {
                attachment_id: record.id.clone(),
                note_id: record.note_id.clone(),
                abs_path: abs_target,
                db_path: self.db_path.clone(),
                provider: Arc::clone(&self.ocr_provider),
            });
            if !accepted {
                record.ocr_status = "failed".to_string();
            }
        }
        Ok(record)
    }

    pub fn list_attachments(
        &self,
        folder_path: Option<&str>,
    ) -> Result<Vec<AttachmentRecord>, VaultError> {
        Ok(attachments::list_attachments(&self.conn, folder_path)?)
    }

    fn rename_leading_title_heading(body: &str, old_title: &str, new_title: &str) -> String {
        let mut offset = 0;
        for line in body.split_inclusive('\n') {
            let without_newline = line.trim_end_matches(['\r', '\n']);
            if without_newline.trim().is_empty() {
                offset += line.len();
                continue;
            }
            let unindented = without_newline.trim_start_matches(' ');
            let indent = without_newline.len() - unindented.len();
            let Some(heading) = unindented.strip_prefix('#') else {
                break;
            };
            if indent > 3 || !heading.starts_with([' ', '\t']) {
                break;
            }
            let text = heading.trim();
            let before_hashes = text.trim_end_matches('#');
            let title = if before_hashes.len() < text.len() && before_hashes.ends_with([' ', '\t']) {
                before_hashes.trim_end()
            } else {
                text
            };
            if normalize_nfc(title) == normalize_nfc(old_title.trim()) {
                let heading_start = offset + without_newline.len() - heading.trim_start().len();
                return format!(
                    "{}{}{}",
                    &body[..heading_start],
                    new_title,
                    &body[offset + without_newline.len()..]
                );
            }
            break;
        }
        body.to_string()
    }

    pub fn rename_note(
        &mut self,
        old_file_path: &str,
        new_title: &str,
    ) -> Result<RenameNoteResult, VaultError> {
        self.rename_note_for_vault(None, old_file_path, new_title)
    }

    /// Issue 20 Fix: Atomic, journaled note rename + backlink refactoring.
    /// 1. Pre-collects all affected files, original contents, and SHA-256 hashes.
    /// 2. Persists a write-ahead rollback journal in the index directory.
    /// 3. Applies target creation, backlink updates, old-file deletion (strictly
    ///    checked), and single-batch SQLite update.
    /// 4. On ANY failure, immediately rolls back all created/modified files to
    ///    their exact original contents and restores SQLite consistency.
    pub fn rename_note_for_vault(
        &mut self,
        vault_id: Option<&str>,
        old_file_path: &str,
        new_title: &str,
    ) -> Result<RenameNoteResult, VaultError> {
        self.check_vault_id(vault_id)?;
        let clean_title = normalize_nfc(new_title.trim());
        if clean_title.is_empty() {
            return Err(VaultError::InvalidPath("new title cannot be empty".into()));
        }

        // --- Phase 1: Pre-flight collection & verification (zero mutations) ---
        let old_abs = resolve_safe_path(&self.root, old_file_path)?;
        let old_rel = frontmatter::relative_path(&self.root, &old_abs);
        let folder_path = db::derive_folder_path(&old_rel);
        let safe_stem: String = clean_title
            .chars()
            .map(|c| match c {
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
                _ => c,
            })
            .collect();
        let new_rel = if folder_path.is_empty() {
            format!("{safe_stem}.md")
        } else {
            format!("{folder_path}/{safe_stem}.md")
        };

        let new_abs = resolve_safe_path(&self.root, &new_rel)?;
        if new_abs != old_abs && new_abs.exists() {
            return Err(VaultError::Conflict(format!(
                "target note already exists: {new_rel}"
            )));
        }

        let old_bytes = fs::read(&old_abs).map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                VaultError::NotFound(old_file_path.to_string())
            } else {
                VaultError::Io(err)
            }
        })?;
        let old_hash = sha256_hex(&old_bytes);
        let old_content = String::from_utf8(old_bytes)
            .map_err(|_| VaultError::InvalidUtf8(old_file_path.to_string()))?;
        let old_split = Frontmatter::split(&old_content);
        let old_title = derive_title(&old_split.frontmatter, &old_rel, old_split.body);
        let old_no_ext = old_rel.strip_suffix(".md").unwrap_or(&old_rel).to_string();
        let new_no_ext = new_rel.strip_suffix(".md").unwrap_or(&new_rel).to_string();

        let had_existing_uuid = old_split.frontmatter.linknote_id().is_some();
        let mut fm = old_split.frontmatter.clone();
        let id = fm
            .linknote_id()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        fm.set_linknote_id(&id);
        fm.set("title", &format!("\"{}\"", clean_title.replace('"', "\\\"")));
        let renamed_body = Self::rename_leading_title_heading(old_split.body, &old_title, &clean_title);
        let rendered_target = fm.render(&renamed_body);
        let new_hash = sha256_hex(rendered_target.as_bytes());
        let updated_at = now_millis();

        let note_meta = NoteMeta {
            id,
            file_path: new_rel.clone(),
            title: clean_title.clone(),
            content_hash: new_hash,
            updated_at,
        };

        struct BacklinkRewritePlan {
            abs_path: PathBuf,
            rel_path: String,
            original_content: String,
            original_hash: String,
            rewritten_content: String,
            new_meta: NoteMeta,
            new_body: String,
            new_fm: Frontmatter,
        }

        let mut updated_backlink_count = 0usize;
        let mut backlink_plans: Vec<BacklinkRewritePlan> = Vec::new();
        let all_files = frontmatter::collect_markdown_files(&self.root)?;

        for path in all_files {
            if path == old_abs || path == new_abs {
                continue;
            }
            let bytes = match fs::read(&path) {
                Ok(b) => b,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(VaultError::Io(err)),
            };
            let Ok(raw) = String::from_utf8(bytes.clone()) else {
                continue;
            };
            let (rewritten, count) = rewrite_wikilinks_in_markdown(
                &raw,
                &old_title,
                &clean_title,
                &old_no_ext,
                &new_no_ext,
            );
            if count > 0 {
                let rel_path = frontmatter::relative_path(&self.root, &path);
                let orig_hash = sha256_hex(&bytes);
                let rewritten_hash = sha256_hex(rewritten.as_bytes());
                let (bl_meta, bl_body, bl_fm) =
                    meta_from_content(&rel_path, &rewritten, rewritten_hash, updated_at);
                updated_backlink_count += count;
                backlink_plans.push(BacklinkRewritePlan {
                    abs_path: path,
                    rel_path,
                    original_content: raw,
                    original_hash: orig_hash,
                    rewritten_content: rewritten,
                    new_meta: bl_meta,
                    new_body: bl_body,
                    new_fm: bl_fm,
                });
            }
        }

        // --- Phase 2: Write durable rollback journal in index data_dir ---
        let data_dir = self
            .db_path
            .parent()
            .ok_or_else(|| VaultError::InvalidPath("invalid index directory".into()))?;
        let journal_path = rename_journal_path_for(data_dir, &self.vault_id);
        let journal = RenameRollbackJournal {
            vault_id: self.vault_id.clone(),
            old_rel: old_rel.clone(),
            new_rel: new_rel.clone(),
            old_original_content: old_content.clone(),
            old_original_hash: old_hash.clone(),
            backlinks: backlink_plans
                .iter()
                .map(|p| RenameJournalBacklinkEntry {
                    rel_path: p.rel_path.clone(),
                    original_content: p.original_content.clone(),
                    original_hash: p.original_hash.clone(),
                })
                .collect(),
        };
        let journal_json = serde_json::to_string(&journal)
            .map_err(|e| VaultError::InvalidPath(format!("journal serialize error: {e}")))?;
        atomic_write(&journal_path, &journal_json)?;

        // --- Phase 3: Staged execution with full rollback on any error ---
        let mut wrote_new_target = false;
        let mut removed_old_target = false;
        let mut modified_backlink_indices: Vec<usize> = Vec::new();

        let step_result = (|| -> Result<(), VaultError> {
            // Re-verify hashes immediately before mutating files
            let current_old_bytes = fs::read(&old_abs).map_err(|err| {
                if err.kind() == std::io::ErrorKind::NotFound {
                    VaultError::NotFound(old_file_path.to_string())
                } else {
                    VaultError::Io(err)
                }
            })?;
            if sha256_hex(&current_old_bytes) != old_hash {
                return Err(VaultError::Conflict(format!(
                    "note modified concurrently during rename: {old_rel}"
                )));
            }
            if new_abs != old_abs && new_abs.exists() {
                return Err(VaultError::Conflict(format!(
                    "target note already exists: {new_rel}"
                )));
            }
            for plan in &backlink_plans {
                let cur_bytes = fs::read(&plan.abs_path)?;
                if sha256_hex(&cur_bytes) != plan.original_hash {
                    return Err(VaultError::Conflict(format!(
                        "backlink note modified concurrently during rename: {}",
                        plan.rel_path
                    )));
                }
            }

            // 1. Write new target note file
            atomic_write(&new_abs, &rendered_target)?;
            wrote_new_target = true;

            // 2. Rewrite each planned backlink note atomically
            for (idx, plan) in backlink_plans.iter().enumerate() {
                atomic_write(&plan.abs_path, &plan.rewritten_content)?;
                modified_backlink_indices.push(idx);
            }

            // 3. Delete old target note file (NEVER ignore removal failures!)
            if new_abs != old_abs {
                fs::remove_file(&old_abs)?;
                removed_old_target = true;
            }

            // 4. Commit all index & link updates in a single SQLite batch transaction
            let mut batch_upserts: Vec<(NoteMeta, String, Frontmatter)> =
                Vec::with_capacity(1 + backlink_plans.len());
            batch_upserts.push((note_meta.clone(), old_split.body.to_string(), fm.clone()));
            for plan in &backlink_plans {
                batch_upserts.push((
                    plan.new_meta.clone(),
                    plan.new_body.clone(),
                    plan.new_fm.clone(),
                ));
            }
            let stale_paths = if !had_existing_uuid && new_abs != old_abs {
                vec![old_rel.clone()]
            } else {
                Vec::new()
            };
            db::upsert_notes_batch(&mut self.conn, &batch_upserts, &stale_paths)?;

            Ok(())
        })();

        // --- Phase 4: Rollback on failure OR commit journal cleanup on success ---
        if let Err(err) = step_result {
            let mut rollback_clean = true;

            // 1. Restore modified backlink files in reverse order
            for &idx in modified_backlink_indices.iter().rev() {
                let plan = &backlink_plans[idx];
                if atomic_write(&plan.abs_path, &plan.original_content).is_err() {
                    rollback_clean = false;
                }
            }

            // 2. Restore original note if it was deleted or overwritten in-place
            if removed_old_target || (wrote_new_target && new_abs == old_abs) {
                if atomic_write(&old_abs, &old_content).is_err() {
                    rollback_clean = false;
                }
            }

            // 3. Delete newly created target file so duplicate UUIDs never remain
            if wrote_new_target && new_abs != old_abs && new_abs.exists() {
                if fs::remove_file(&new_abs).is_err() {
                    rollback_clean = false;
                }
            }

            // 4. Reconcile SQLite index for affected paths
            let mut affected_paths = vec![old_rel, new_rel];
            for &idx in &modified_backlink_indices {
                affected_paths.push(backlink_plans[idx].rel_path.clone());
            }
            if self.sync_paths(&affected_paths).is_err() {
                rollback_clean = false;
            }

            // Only delete journal if every rollback step succeeded; otherwise keep
            // it on disk so startup crash recovery completes restoration on reopen.
            if rollback_clean {
                let _ = fs::remove_file(&journal_path);
            }
            return Err(err);
        }

        let _ = fs::remove_file(&journal_path);
        Ok(RenameNoteResult {
            note: note_meta,
            updated_backlink_count,
        })
    }

    pub fn load_yjs_state(
        &self,
        vault_id: Option<&str>,
        note_id: &str,
    ) -> Result<Option<YjsPersistedState>, VaultError> {
        self.check_vault_id(vault_id)?;
        Ok(db::load_yjs_state(&self.sync_conn, note_id)?)
    }

    pub fn save_yjs_state(&mut self, payload: SaveYjsStatePayload) -> Result<(), VaultError> {
        self.check_vault_id(payload.vault_id.as_deref())?;
        db::save_yjs_state(
            &self.sync_conn,
            &payload.note_id,
            &payload.state_blob,
            payload.last_exported_hash.as_deref(),
            now_millis(),
        )?;
        Ok(())
    }

    /// H-02 Fix: Safely moves the note file into `<vault_root>/.trash/` (recoverable on disk,
    /// ignored by markdown indexing) and removes it from SQLite so deleted notes never resurrect.
    pub fn delete_note(
        &mut self,
        vault_id: Option<&str>,
        file_path: &str,
    ) -> Result<(), VaultError> {
        self.check_vault_id(vault_id)?;
        let target = resolve_safe_path(&self.root, file_path)?;
        let rel_path = frontmatter::relative_path(&self.root, &target);

        validate_note_path(&rel_path)?;
        let archive = if target.try_exists()? {
            if !target.is_file() {
                return Err(VaultError::InvalidPath(file_path.to_owned()));
            }
            let trash_dir = self.root.join(".trash");
            fs::create_dir_all(&trash_dir)?;
            if fs::canonicalize(&trash_dir)? != trash_dir {
                return Err(VaultError::PathEscape("invalid trash directory".into()));
            }
            let archive = trash_dir.join(format!("{}-{}.md", now_millis(), Uuid::new_v4()));
            fs::rename(&target, &archive)?;
            Some(archive)
        } else {
            None
        };

        if let Err(err) = db::remove_note_by_path(&mut self.conn, &rel_path) {
            if let Some(archive) = archive {
                if !target.try_exists()? {
                    fs::rename(archive, target)?;
                }
            }
            return Err(err.into());
        }
        Ok(())
    }

    /// H-03 Fix: Moves an existing note to `target_folder_path` while preserving its exact
    /// `linknote_id` (UUID), frontmatter, and path-based wikilinks with full rollback journaling.
    pub fn move_note(
        &mut self,
        vault_id: Option<&str>,
        old_file_path: &str,
        target_folder_path: Option<&str>,
    ) -> Result<NoteDocument, VaultError> {
        self.check_vault_id(vault_id)?;
        let old_abs = resolve_safe_path(&self.root, old_file_path)?;
        let old_rel = frontmatter::relative_path(&self.root, &old_abs);
        validate_note_path(&old_rel)?;
        let old_folder = db::derive_folder_path(&old_rel);

        let clean_folder = match target_folder_path {
            Some(f) if !f.trim().is_empty() => {
                let trimmed = f.trim().trim_matches('/').trim_matches('\\');
                if trimmed.is_empty() {
                    String::new()
                } else {
                    let folder_abs = resolve_safe_path(&self.root, trimmed)?;
                    fs::create_dir_all(&folder_abs)?;
                    let folder_abs = resolve_safe_path(&self.root, trimmed)?;
                    frontmatter::relative_path(&self.root, &folder_abs)
                }
            }
            _ => String::new(),
        };

        if old_folder == clean_folder {
            return self.read_note(&old_rel);
        }

        let old_bytes = fs::read(&old_abs).map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                VaultError::NotFound(old_file_path.to_string())
            } else {
                VaultError::Io(err)
            }
        })?;
        let old_hash = sha256_hex(&old_bytes);
        let old_content = String::from_utf8(old_bytes)
            .map_err(|_| VaultError::InvalidUtf8(old_file_path.to_string()))?;
        let old_split = Frontmatter::split(&old_content);
        let title = derive_title(&old_split.frontmatter, &old_rel, old_split.body);
        let file_stem = Path::new(&old_rel)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled");

        let mut new_rel = String::new();
        let mut new_abs = PathBuf::new();
        for attempt in 1usize..=10_000 {
            let candidate_name = if attempt == 1 {
                format!("{file_stem}.md")
            } else {
                format!("{file_stem} {attempt}.md")
            };
            let rel = if clean_folder.is_empty() {
                candidate_name
            } else {
                format!("{clean_folder}/{candidate_name}")
            };
            let abs = resolve_safe_path(&self.root, &rel)?;
            if abs == old_abs || !abs.exists() {
                new_rel = rel;
                new_abs = abs;
                break;
            }
        }
        if new_rel.is_empty() {
            return Err(VaultError::Conflict(format!(
                "unable to allocate target path in folder {clean_folder}"
            )));
        }

        validate_note_path(&new_rel)?;
        let had_existing_id = old_split.frontmatter.linknote_id().is_some();
        let mut fm = old_split.frontmatter.clone();
        let id = fm
            .linknote_id()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        fm.set_linknote_id(&id);
        let rendered_target = fm.render(old_split.body);
        let new_hash = sha256_hex(rendered_target.as_bytes());
        let updated_at = now_millis();

        let old_no_ext = old_rel.strip_suffix(".md").unwrap_or(&old_rel).to_string();
        let new_no_ext = new_rel.strip_suffix(".md").unwrap_or(&new_rel).to_string();

        struct MoveBacklinkPlan {
            abs_path: PathBuf,
            rel_path: String,
            original_content: String,
            original_hash: String,
            rewritten_content: String,
            new_meta: NoteMeta,
            new_body: String,
            new_fm: Frontmatter,
        }

        let mut backlink_plans: Vec<MoveBacklinkPlan> = Vec::new();
        for path in frontmatter::collect_markdown_files(&self.root)? {
            if path == old_abs || path == new_abs {
                continue;
            }
            let bytes = match fs::read(&path) {
                Ok(b) => b,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(VaultError::Io(err)),
            };
            let Ok(raw) = String::from_utf8(bytes.clone()) else {
                continue;
            };
            let (rewritten, count) =
                rewrite_wikilinks_in_markdown(&raw, &title, &title, &old_no_ext, &new_no_ext);
            if count > 0 && raw != rewritten {
                let rel_path = frontmatter::relative_path(&self.root, &path);
                let orig_hash = sha256_hex(&bytes);
                let rewritten_hash = sha256_hex(rewritten.as_bytes());
                let (bl_meta, bl_body, bl_fm) =
                    meta_from_content(&rel_path, &rewritten, rewritten_hash, updated_at);
                backlink_plans.push(MoveBacklinkPlan {
                    abs_path: path,
                    rel_path,
                    original_content: raw,
                    original_hash: orig_hash,
                    rewritten_content: rewritten,
                    new_meta: bl_meta,
                    new_body: bl_body,
                    new_fm: bl_fm,
                });
            }
        }

        let data_dir = self
            .db_path
            .parent()
            .ok_or_else(|| VaultError::InvalidPath("invalid index directory".into()))?;
        let journal_path = rename_journal_path_for(data_dir, &self.vault_id);
        let journal = RenameRollbackJournal {
            vault_id: self.vault_id.clone(),
            old_rel: old_rel.clone(),
            new_rel: new_rel.clone(),
            old_original_content: old_content.clone(),
            old_original_hash: old_hash.clone(),
            backlinks: backlink_plans
                .iter()
                .map(|p| RenameJournalBacklinkEntry {
                    rel_path: p.rel_path.clone(),
                    original_content: p.original_content.clone(),
                    original_hash: p.original_hash.clone(),
                })
                .collect(),
        };
        let journal_json = serde_json::to_string(&journal)
            .map_err(|e| VaultError::InvalidPath(format!("journal serialize error: {e}")))?;
        atomic_write(&journal_path, &journal_json)?;

        let note_meta = NoteMeta {
            id,
            file_path: new_rel.clone(),
            title,
            content_hash: new_hash,
            updated_at,
        };

        let mut wrote_new = false;
        let mut removed_old = false;
        let mut modified_bl: Vec<usize> = Vec::new();

        let exec_res = (|| -> Result<(), VaultError> {
            let cur_bytes = fs::read(&old_abs)?;
            if sha256_hex(&cur_bytes) != old_hash {
                return Err(VaultError::Conflict(format!(
                    "note modified concurrently during move: {old_rel}"
                )));
            }
            if new_abs != old_abs && new_abs.exists() {
                return Err(VaultError::Conflict(format!(
                    "target note already exists: {new_rel}"
                )));
            }
            atomic_write(&new_abs, &rendered_target)?;
            wrote_new = true;

            for (idx, plan) in backlink_plans.iter().enumerate() {
                if sha256_hex(&fs::read(&plan.abs_path)?) != plan.original_hash {
                    return Err(VaultError::Conflict(plan.rel_path.clone()));
                }
                atomic_write(&plan.abs_path, &plan.rewritten_content)?;
                modified_bl.push(idx);
            }

            if new_abs != old_abs {
                if sha256_hex(&fs::read(&old_abs)?) != old_hash {
                    return Err(VaultError::Conflict(old_rel.clone()));
                }
                fs::remove_file(&old_abs)?;
                removed_old = true;
            }

            let mut batch_upserts = Vec::with_capacity(1 + backlink_plans.len());
            batch_upserts.push((
                note_meta.clone(),
                old_split.body.to_string(),
                fm.clone(),
            ));
            for plan in &backlink_plans {
                batch_upserts.push((
                    plan.new_meta.clone(),
                    plan.new_body.clone(),
                    plan.new_fm.clone(),
                ));
            }
            let stale = if !had_existing_id && new_abs != old_abs {
                vec![old_rel.clone()]
            } else {
                Vec::new()
            };
            db::upsert_notes_batch(&mut self.conn, &batch_upserts, &stale)?;
            Ok(())
        })();

        if let Err(err) = exec_res {
            let mut clean = true;
            for &idx in modified_bl.iter().rev() {
                if atomic_write(&backlink_plans[idx].abs_path, &backlink_plans[idx].original_content)
                    .is_err()
                {
                    clean = false;
                }
            }
            if removed_old || (wrote_new && new_abs == old_abs) {
                if atomic_write(&old_abs, &old_content).is_err() {
                    clean = false;
                }
            }
            if wrote_new && new_abs != old_abs && new_abs.exists() {
                if fs::remove_file(&new_abs).is_err() {
                    clean = false;
                }
            }
            let mut affected = vec![old_rel, new_rel];
            for &idx in &modified_bl {
                affected.push(backlink_plans[idx].rel_path.clone());
            }
            if self.sync_paths(&affected).is_err() {
                clean = false;
            }
            if clean {
                let _ = fs::remove_file(&journal_path);
            }
            return Err(err);
        }

        let _ = fs::remove_file(&journal_path);
        Ok(NoteDocument {
            meta: note_meta,
            content: old_split.body.to_string(),
        })
    }

    /// H-06 & H-07 Fix: Atomically writes or updates a remotely synced note while strictly
    /// preserving its remote `id`, checking `expected_hash` conflicts without falling back to
    /// duplicate UUID creation, and persisting body + metadata in a single atomic file write.
    pub fn upsert_synced_note(
        &mut self,
        payload: UpsertSyncedNotePayload,
    ) -> Result<NoteDocument, VaultError> {
        self.check_vault_id(payload.vault_id.as_deref())?;
        let remote_id = payload.id.trim().to_string();
        let mut id_check = Frontmatter::default();
        id_check.set_linknote_id(&remote_id);
        if id_check.linknote_id().as_deref() != Some(remote_id.as_str()) {
            return Err(VaultError::InvalidPath("invalid remote note id".into()));
        }
        validate_note_path(&payload.file_path)?;
        let prev_path_for_id = db::find_note_path_by_id(&self.conn, &remote_id)?;
        let requested_abs = resolve_safe_path(&self.root, &payload.file_path)?;
        if let Some(parent) = requested_abs.parent() {
            fs::create_dir_all(parent)?;
        }
        let requested_abs = resolve_safe_path(&self.root, &payload.file_path)?;
        let mut target_rel = frontmatter::relative_path(&self.root, &requested_abs);
        validate_note_path(&target_rel)?;
        let mut target_abs = requested_abs;

        // Read existing file at target_abs (if any) — propagate IO/permission errors instead of
        // misclassifying them as NotFound (H-07)!
        let mut existing_target_bytes: Option<Vec<u8>> = match fs::read(&target_abs) {
            Ok(b) => Some(b),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(err) => return Err(VaultError::Io(err)),
        };

        // If a DIFFERENT note ID already occupies target_abs, allocate a non-colliding path
        // so we never overwrite an unrelated local note!
        if let Some(bytes) = existing_target_bytes.as_ref() {
            let text = String::from_utf8_lossy(bytes);
            let split = Frontmatter::split(&text);
            if split.frontmatter.linknote_id().as_deref() != Some(&remote_id) {
                let folder = db::derive_folder_path(&target_rel);
                let stem = Path::new(&target_rel)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("동기화 노트");
                let mut allocated = false;
                for attempt in 2usize..=10_000 {
                    let cand = if folder.is_empty() {
                        format!("{stem} {attempt}.md")
                    } else {
                        format!("{folder}/{stem} {attempt}.md")
                    };
                    let cand_abs = resolve_safe_path(&self.root, &cand)?;
                    if !cand_abs.exists() {
                        target_rel = cand;
                        target_abs = cand_abs;
                        existing_target_bytes = None;
                        allocated = true;
                        break;
                    }
                }
                if !allocated {
                    return Err(VaultError::Conflict(format!(
                        "unable to resolve path collision for synced note {remote_id}"
                    )));
                }
            }
        }

        // A path change must validate the previous file before replacing it.
        let previous = prev_path_for_id.as_deref()
            .filter(|path| *path != target_rel)
            .map(|path| resolve_safe_path(&self.root, path))
            .transpose()?;
        let original = match previous.as_ref() {
            Some(path) => {
                if existing_target_bytes.is_some() {
                    return Err(VaultError::Conflict(target_rel));
                }
                Some(fs::read(path)?)
            }
            None => existing_target_bytes,
        };
        let original_hash = original.as_deref().map(sha256_hex);
        if let Some(expected) = payload.expected_hash.as_deref() {
            if original_hash.as_deref() != Some(expected) {
                return Err(VaultError::Conflict(target_rel));
            }
        }

        let mut fm = match original.as_deref() {
            Some(bytes) => {
                let text = std::str::from_utf8(bytes)
                    .map_err(|_| VaultError::InvalidUtf8(target_rel.clone()))?;
                let fm = Frontmatter::split(text).frontmatter;
                if fm.linknote_id().as_deref() != Some(&remote_id) {
                    return Err(VaultError::Conflict(target_rel));
                }
                fm
            }
            None => Frontmatter::default(),
        };

        let body_split = Frontmatter::split(&payload.content);
        if body_split.has_frontmatter {
            fm.merge_from(&body_split.frontmatter);
        }

        let clean_title = normalize_nfc(payload.title.trim());
        let final_title = if clean_title.is_empty() {
            "제목 없는 노트".to_string()
        } else {
            clean_title
        };
        let clean_status = normalize_nfc(payload.status.trim());

        fm.set_linknote_id(&remote_id);
        fm.set("title", &format!("\"{}\"", final_title.replace('"', "\\\"")));
        if !clean_status.is_empty() {
            fm.set(
                "status",
                &format!("\"{}\"", clean_status.replace('"', "\\\"")),
            );
        }
        match payload.due_date.as_deref().map(str::trim) {
            Some(d) if !d.is_empty() => fm.set("due_date", &format!("\"{d}\"")),
            _ => {
                fm.remove("due_date");
                fm.remove("date");
            }
        }
        match payload.assignee.as_deref().map(str::trim) {
            Some(a) if !a.is_empty() => {
                let ca = normalize_nfc(a);
                fm.set("assignee", &format!("\"{}\"", ca.replace('"', "\\\"")));
            }
            _ => fm.remove("assignee"),
        }
        fm.set_tags(&payload.tags);

        let body = body_split.body.to_string();
        let file_content = fm.render(&body);

        // Single atomic write for BOTH body and metadata (H-07)
        atomic_write(&target_abs, &file_content)?;

        if let Some(path) = previous {
            let remove_result = (|| -> Result<(), VaultError> {
                if fs::read(&path)? != original.as_deref().unwrap_or_default() {
                    return Err(VaultError::Conflict(target_rel.clone()));
                }
                fs::remove_file(path)?;
                Ok(())
            })();
            if let Err(err) = remove_result {
                if fs::read(&target_abs)? == file_content.as_bytes() {
                    fs::remove_file(&target_abs)?;
                }
                return Err(err);
            }
        }

        let hash = sha256_hex(file_content.as_bytes());
        let updated_at = if payload.updated_at > 0 {
            payload.updated_at
        } else {
            now_millis()
        };
        let meta = NoteMeta {
            id: remote_id,
            file_path: target_rel,
            title: derive_title(&fm, target_abs.to_string_lossy().as_ref(), &body),
            content_hash: hash,
            updated_at,
        };
        db::upsert_note_with_frontmatter(&mut self.conn, &meta, &body, &fm)?;

        Ok(NoteDocument { meta, content: body })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RenameJournalBacklinkEntry {
    rel_path: String,
    original_content: String,
    original_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RenameRollbackJournal {
    vault_id: String,
    old_rel: String,
    new_rel: String,
    old_original_content: String,
    old_original_hash: String,
    backlinks: Vec<RenameJournalBacklinkEntry>,
}

pub(crate) fn rename_journal_path_for(data_dir: &Path, vault_id: &str) -> PathBuf {
    data_dir.join(format!(".linknote-rename-journal-{vault_id}.json"))
}

pub(crate) fn recover_rename_journal_if_present(
    vault_root: &Path,
    journal_path: &Path,
) -> Result<(), VaultError> {
    if !journal_path.exists() {
        return Ok(());
    }
    let raw = fs::read_to_string(journal_path)?;
    let journal: RenameRollbackJournal = match serde_json::from_str(&raw) {
        Ok(j) => j,
        Err(_) => {
            // Unparseable partial journal file written before rename began -> safe to discard
            let _ = fs::remove_file(journal_path);
            return Ok(());
        }
    };

    for entry in journal.backlinks.iter().rev() {
        if let Ok(abs) = resolve_safe_path(vault_root, &entry.rel_path) {
            atomic_write(&abs, &entry.original_content)?;
        }
    }

    let old_abs = resolve_safe_path(vault_root, &journal.old_rel)?;
    atomic_write(&old_abs, &journal.old_original_content)?;

    if journal.new_rel != journal.old_rel {
        if let Ok(new_abs) = resolve_safe_path(vault_root, &journal.new_rel) {
            if new_abs.exists() {
                fs::remove_file(&new_abs)?;
            }
        }
    }

    let _ = fs::remove_file(journal_path);
    Ok(())
}

fn validate_note_path(path: &str) -> Result<(), VaultError> {
    if !path.to_ascii_lowercase().ends_with(".md")
        || path.split(['/', '\\']).any(|part| part.starts_with('.'))
    {
        return Err(VaultError::InvalidPath(path.to_owned()));
    }
    Ok(())
}

fn rewrite_wikilinks_in_markdown(
    markdown: &str,
    old_title: &str,
    new_title: &str,
    old_no_ext: &str,
    new_no_ext: &str,
) -> (String, usize) {
    let old_title_key = normalize_nfc(old_title.trim()).to_lowercase();
    let old_path_key = normalize_nfc(old_no_ext.trim()).to_lowercase();

    let mut out = String::with_capacity(markdown.len());
    let mut cursor = 0usize;
    let mut replacements = 0usize;

    while let Some(rel_start) = markdown[cursor..].find("[[") {
        let start = cursor + rel_start;
        let inner_start = start + 2;
        let Some(rel_end) = markdown[inner_start..].find("]]") else {
            break;
        };
        let end = inner_start + rel_end;
        let inner = &markdown[inner_start..end];
        out.push_str(&markdown[cursor..start]);

        if !inner.contains('\n') {
            let (raw_target, alias) = match inner.split_once('|') {
                Some((t, a)) => (t.trim(), Some(a.trim())),
                None => (inner.trim(), None),
            };
            let key = normalize_nfc(raw_target).to_lowercase();
            let replacement_target = if key == old_title_key {
                Some(new_title)
            } else if key == old_path_key {
                Some(new_no_ext)
            } else {
                None
            };

            if let Some(next_target) = replacement_target {
                replacements += 1;
                if let Some(a) = alias {
                    out.push_str(&format!("[[{next_target}|{a}]]"));
                } else {
                    out.push_str(&format!("[[{next_target}]]"));
                }
            } else {
                out.push_str(&markdown[start..end + 2]);
            }
        } else {
            out.push_str(&markdown[start..end + 2]);
        }
        cursor = end + 2;
    }

    out.push_str(&markdown[cursor..]);
    (out, replacements)
}

fn meta_from_content(
    rel_path: &str,
    content: &str,
    content_hash: String,
    updated_at: i64,
) -> (NoteMeta, String, Frontmatter) {
    let split = Frontmatter::split(content);
    let id = split
        .frontmatter
        .linknote_id()
        .unwrap_or_else(|| format!("path:{rel_path}"));
    let title = derive_title(&split.frontmatter, rel_path, split.body);
    let meta = NoteMeta {
        id,
        file_path: rel_path.to_string(),
        title,
        content_hash,
        updated_at,
    };
    (meta, split.body.to_string(), split.frontmatter)
}

fn derive_title(fm: &Frontmatter, rel_path: &str, body: &str) -> String {
    if let Some(title) = fm.get("title") {
        let trimmed = title.trim();
        if !trimmed.is_empty() {
            return normalize_nfc(trimmed);
        }
    }
    for line in body.lines() {
        let trimmed = line.trim_start();
        if let Some(heading) = trimmed.strip_prefix("# ") {
            let heading = heading.trim();
            if !heading.is_empty() {
                return normalize_nfc(heading);
            }
        }
    }
    let stem = Path::new(rel_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled");
    normalize_nfc(stem)
}

pub(crate) fn atomic_write(target: &Path, content: &str) -> Result<(), VaultError> {
    atomic_write_bytes(target, content.as_bytes())
}

pub(crate) fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), VaultError> {
    let parent = target
        .parent()
        .ok_or_else(|| VaultError::InvalidPath(format!("invalid target: {}", target.display())))?;
    fs::create_dir_all(parent)?;

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("note.md");
    let tmp_name = format!(".{}.{}.tmp", file_name, Uuid::new_v4());
    let tmp_path = parent.join(tmp_name);

    let result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        if let Ok(meta) = fs::metadata(target) {
            let _ = fs::set_permissions(&tmp_path, meta.permissions());
        }
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, target)?;
        #[cfg(unix)]
        {
            if let Ok(dir) = File::open(parent) {
                let _ = dir.sync_all();
            }
        }
        Ok(())
    })();

    if let Err(err) = result {
        let _ = fs::remove_file(&tmp_path);
        return Err(VaultError::Io(err));
    }
    Ok(())
}

fn default_index_dir() -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        #[cfg(target_os = "macos")]
        {
            return PathBuf::from(&home)
                .join("Library")
                .join("Application Support")
                .join("org.linknote.app")
                .join("vault-index");
        }
        #[cfg(not(target_os = "macos"))]
        {
            return PathBuf::from(&home)
                .join(".local")
                .join("share")
                .join("org.linknote.app")
                .join("vault-index");
        }
    }
    std::env::temp_dir()
        .join("org.linknote.app")
        .join("vault-index")
}

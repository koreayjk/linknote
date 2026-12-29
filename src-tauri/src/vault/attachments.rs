use std::fs;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db;
use crate::vault::frontmatter::{normalize_nfc, relative_path, resolve_safe_path};
use crate::vault::{atomic_write_bytes, now_millis, sha256_hex, VaultError};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRecord {
    pub id: String,
    pub note_id: Option<String>,
    pub rel_path: String,
    pub markdown_link: String,
    pub folder_path: String,
    pub sha256: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub ocr_status: String,
    pub ocr_text: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAttachmentPayload {
    #[serde(default)]
    pub vault_id: Option<String>,
    pub note_file_path: String,
    pub file_name: String,
    pub bytes: Vec<u8>,
}

pub fn sanitize_file_name(raw: &str) -> Result<(String, String), VaultError> {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| normalize_nfc(s.trim()))
        .unwrap_or_default();

    if base.is_empty() || base == "." || base == ".." || base.contains('\0') {
        return Err(VaultError::InvalidPath(format!(
            "invalid attachment file name: {raw:?}"
        )));
    }

    let cleaned: String = base
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            _ => c,
        })
        .collect();

    let path = Path::new(&cleaned);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("attachment")
        .to_string();
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    Ok((stem, ext))
}

pub fn infer_mime_type(ext: &str) -> (&'static str, bool) {
    match ext {
        "png" => ("image/png", true),
        "jpg" | "jpeg" => ("image/jpeg", true),
        "webp" => ("image/webp", true),
        "gif" => ("image/gif", true),
        "heic" => ("image/heic", true),
        "pdf" => ("application/pdf", true),
        _ => ("application/octet-stream", false),
    }
}

pub fn save_attachment_to_folder(
    vault_root: &Path,
    conn: &mut Connection,
    payload: SaveAttachmentPayload,
    restore: bool,
) -> Result<(AttachmentRecord, std::path::PathBuf, bool), VaultError> {
    let note_abs = resolve_safe_path(vault_root, &payload.note_file_path)?;
    let note_rel = relative_path(vault_root, &note_abs);
    let folder_path = db::derive_folder_path(&note_rel);

    let (stem, ext) = sanitize_file_name(&payload.file_name)?;
    let sha256 = sha256_hex(&payload.bytes);
    let short_hash = &sha256[..8];
    let file_name = if restore {
        if payload.file_name.contains(['/', '\\', ':']) || payload.file_name.starts_with('.')
            || matches!(ext.as_str(), "md" | "markdown")
        {
            return Err(VaultError::InvalidPath(payload.file_name));
        }
        payload.file_name
    } else if ext.is_empty() {
        format!("{stem}-{short_hash}")
    } else {
        format!("{stem}-{short_hash}.{ext}")
    };

    let rel_path = if folder_path.is_empty() {
        format!("assets/{file_name}")
    } else {
        format!("{folder_path}/assets/{file_name}")
    };
    let markdown_link = format!("assets/{file_name}");

    let abs_target = resolve_safe_path(vault_root, &rel_path)?;
    if let Some(parent) = abs_target.parent() {
        fs::create_dir_all(parent)?;
    }
    let abs_target = resolve_safe_path(vault_root, &rel_path)?;
    if relative_path(vault_root, &abs_target) != rel_path {
        return Err(VaultError::InvalidPath(rel_path));
    }
    if abs_target.try_exists()? {
        if fs::read(&abs_target)? != payload.bytes {
            return Err(VaultError::Conflict(rel_path));
        }
    } else {
        atomic_write_bytes(&abs_target, &payload.bytes)?;
    }

    let (mime_type, supports_ocr) = infer_mime_type(&ext);
    let note_id: Option<String> = conn
        .query_row(
            "SELECT id FROM notes WHERE file_path = ?1",
            params![note_rel],
            |row| row.get(0),
        )
        .optional()?;

    let existing_id: Option<String> = conn
        .query_row(
            "SELECT id FROM attachments WHERE rel_path = ?1",
            params![rel_path],
            |row| row.get(0),
        )
        .optional()?;

    let id = existing_id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let ocr_status = if supports_ocr { "pending" } else { "skipped" }.to_string();
    let updated_at = now_millis();
    let size_bytes = payload.bytes.len() as i64;

    conn.execute(
        "INSERT INTO attachments (id, note_id, rel_path, folder_path, sha256, mime_type, size_bytes, ocr_status, ocr_text, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '', ?9)
         ON CONFLICT(rel_path) DO UPDATE SET
            note_id = excluded.note_id,
            sha256 = excluded.sha256,
            mime_type = excluded.mime_type,
            size_bytes = excluded.size_bytes,
            ocr_status = excluded.ocr_status,
            updated_at = excluded.updated_at",
        params![
            id,
            note_id,
            rel_path,
            folder_path,
            sha256,
            mime_type,
            size_bytes,
            ocr_status,
            updated_at
        ],
    )?;

    let record = AttachmentRecord {
        id,
        note_id,
        rel_path,
        markdown_link,
        folder_path,
        sha256,
        mime_type: mime_type.to_string(),
        size_bytes,
        ocr_status,
        ocr_text: String::new(),
        updated_at,
    };

    Ok((record, abs_target, supports_ocr))
}

pub fn list_attachments(
    conn: &Connection,
    folder_path: Option<&str>,
) -> Result<Vec<AttachmentRecord>, rusqlite::Error> {
    let sql = if folder_path.is_some() {
        "SELECT id, note_id, rel_path, folder_path, sha256, mime_type, size_bytes, ocr_status, ocr_text, updated_at
         FROM attachments
         WHERE folder_path = ?1
         ORDER BY updated_at DESC"
    } else {
        "SELECT id, note_id, rel_path, folder_path, sha256, mime_type, size_bytes, ocr_status, ocr_text, updated_at
         FROM attachments
         ORDER BY updated_at DESC"
    };

    let mut stmt = conn.prepare(sql)?;
    let mapper = |row: &rusqlite::Row<'_>| -> Result<AttachmentRecord, rusqlite::Error> {
        let rel_path: String = row.get(2)?;
        let file_name = Path::new(&rel_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&rel_path);
        Ok(AttachmentRecord {
            id: row.get(0)?,
            note_id: row.get(1)?,
            markdown_link: format!("assets/{file_name}"),
            rel_path,
            folder_path: row.get(3)?,
            sha256: row.get(4)?,
            mime_type: row.get(5)?,
            size_bytes: row.get(6)?,
            ocr_status: row.get(7)?,
            ocr_text: row.get(8)?,
            updated_at: row.get(9)?,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::VaultState;

    #[test]
    fn restore_preserves_asset_path_bytes_and_prevents_overwrite() {
        let temp = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let root = temp.join("vault");
        fs::create_dir_all(&root).unwrap();
        {
            let mut vault = VaultState::open_with_data_dir(&root, &temp.join("db")).unwrap();
            let vault_id = vault.vault_id().to_string();
            let mut payload = SaveAttachmentPayload {
                vault_id: Some(vault_id.clone()),
                note_file_path: "notes/doc.md".into(),
                file_name: "saved.bin".into(),
                bytes: vec![0, 255, 4],
            };
            let record = vault.store_attachment(payload.clone(), true).unwrap();
            assert_eq!(record.rel_path, "notes/assets/saved.bin");
            vault.store_attachment(payload.clone(), true).unwrap();
            payload.bytes.push(9);
            assert!(vault.store_attachment(payload, true).is_err());
            assert_eq!(
                vault.read_attachment_bytes(&vault_id, &record.rel_path).unwrap(),
                vec![0, 255, 4]
            );
            assert!(vault.read_attachment_bytes("wrong", &record.rel_path).is_err());
            assert!(vault.read_attachment_bytes(&vault_id, "notes/doc.md").is_err());
        }
        fs::remove_dir_all(temp).unwrap();
    }
}

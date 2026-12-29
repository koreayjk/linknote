pub mod clipper;
mod google;
pub mod credentials;
pub mod db;
pub mod ocr;
pub mod vault;

use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use vault::attachments::{AttachmentRecord, SaveAttachmentPayload};
use vault::watcher::VaultWatcher;
use vault::{
    BacklinkItem, CreateNotePayload, NoteDocument, NoteMeta, NoteMetadataRecord, RenameNoteResult,
    SaveNotePayload, SaveNoteResult, SaveYjsStatePayload, SearchResult, SyncPathsResult,
    UpdateNoteMetadataPayload, UpsertSyncedNotePayload, VaultInfo, VaultState, YjsPersistedState,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultChangedPayload {
    paths: Vec<String>,
}

#[derive(Default)]
pub struct AppState {
    pub vault: Mutex<Option<VaultState>>,
    pub watcher: Mutex<Option<VaultWatcher>>,
}

fn with_vault<T>(
    state: &State<'_, AppState>,
    f: impl FnOnce(&mut VaultState) -> Result<T, vault::VaultError>,
) -> Result<T, String> {
    let mut guard = state
        .vault
        .lock()
        .map_err(|_| "Vault state lock poisoned".to_string())?;
    let vault = guard
        .as_mut()
        .ok_or_else(|| "No vault is open".to_string())?;
    f(vault).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_vault(
    root_path: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VaultInfo, String> {
    // 1. Initialize new VaultState and VaultWatcher BEFORE acquiring state locks.
    let opened = VaultState::open(Path::new(&root_path)).map_err(|e| e.to_string())?;
    let vault_id = opened.vault_id().to_string();
    let note_count = opened.note_count().map_err(|e| e.to_string())?;
    let watcher_root = opened.root().to_path_buf();

    let new_watcher = VaultWatcher::start(&watcher_root, move |paths| {
        let _ = app.emit("vault:changed", VaultChangedPayload { paths });
    })
    .ok();

    // 2. Issue 18 Fix: Swap `VaultState` and `VaultWatcher` out of the Mutexes
    // and release BOTH locks immediately so `join()` never blocks while locked.
    let old_vault = {
        let mut guard = state
            .vault
            .lock()
            .map_err(|_| "Vault state lock poisoned".to_string())?;
        guard.replace(opened)
    };

    let old_watcher = {
        if let Ok(mut w_guard) = state.watcher.lock() {
            match new_watcher {
                Some(w) => w_guard.replace(w),
                None => w_guard.take(),
            }
        } else {
            None
        }
    };

    // 3. Outside all Mutex locks: signal cancellation, kill any active OCR child
    // process, and join previous background worker/watcher threads cleanly.
    if let Some(mut prev_vault) = old_vault {
        prev_vault.shutdown_workers();
        drop(prev_vault);
    }
    drop(old_watcher);

    Ok(VaultInfo {
        vault_id,
        root_path,
        note_count,
    })
}

#[tauri::command]
fn list_notes(state: State<'_, AppState>) -> Result<Vec<NoteMeta>, String> {
    with_vault(&state, |vault| vault.list_notes())
}

#[tauri::command]
fn list_note_documents(state: State<'_, AppState>) -> Result<Vec<NoteDocument>, String> {
    with_vault(&state, |vault| vault.list_note_documents())
}

#[tauri::command]
fn read_note(file_path: String, state: State<'_, AppState>) -> Result<NoteDocument, String> {
    with_vault(&state, |vault| vault.read_note(&file_path))
}

#[tauri::command]
fn create_note(
    payload: CreateNotePayload,
    state: State<'_, AppState>,
) -> Result<NoteDocument, String> {
    with_vault(&state, |vault| vault.create_note(payload))
}

#[tauri::command]
fn save_note(
    payload: SaveNotePayload,
    state: State<'_, AppState>,
) -> Result<SaveNoteResult, String> {
    with_vault(&state, |vault| vault.save_note(payload))
}

#[tauri::command]
fn search_notes(
    query: String,
    limit: Option<usize>,
    offset: Option<usize>,
    after: Option<SearchResult>,
    state: State<'_, AppState>,
) -> Result<Vec<SearchResult>, String> {
    with_vault(&state, |vault| {
        vault.search_page(&query, limit.unwrap_or(30), offset.unwrap_or(0), after.as_ref())
    })
}

#[tauri::command]
fn get_backlinks(
    note_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<BacklinkItem>, String> {
    with_vault(&state, |vault| vault.get_backlinks(&note_id))
}

#[tauri::command]
fn list_note_metadata(
    folder_path: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<NoteMetadataRecord>, String> {
    with_vault(&state, |vault| vault.list_note_metadata(folder_path.as_deref()))
}

#[tauri::command]
fn list_folders(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    with_vault(&state, |vault| vault.list_folders())
}

#[tauri::command]
fn update_note_metadata(
    payload: UpdateNoteMetadataPayload,
    state: State<'_, AppState>,
) -> Result<NoteMetadataRecord, String> {
    with_vault(&state, |vault| vault.update_note_metadata(payload))
}

#[tauri::command]
fn save_attachment(
    payload: SaveAttachmentPayload,
    state: State<'_, AppState>,
) -> Result<AttachmentRecord, String> {
    with_vault(&state, |vault| vault.save_attachment(payload))
}

#[tauri::command]
fn read_attachment_bytes(
    vault_id: String,
    rel_path: String,
    state: State<'_, AppState>,
) -> Result<Vec<u8>, String> {
    with_vault(&state, |vault| vault.read_attachment_bytes(&vault_id, &rel_path))
}

#[tauri::command]
fn restore_attachment(
    payload: SaveAttachmentPayload,
    state: State<'_, AppState>,
) -> Result<AttachmentRecord, String> {
    with_vault(&state, |vault| vault.store_attachment(payload, true))
}

#[tauri::command]
fn list_attachments(
    folder_path: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<AttachmentRecord>, String> {
    with_vault(&state, |vault| vault.list_attachments(folder_path.as_deref()))
}

#[tauri::command]
fn rename_note(
    vault_id: Option<String>,
    old_file_path: String,
    new_title: String,
    state: State<'_, AppState>,
) -> Result<RenameNoteResult, String> {
    with_vault(&state, |vault| {
        vault.rename_note_for_vault(vault_id.as_deref(), &old_file_path, &new_title)
    })
}

#[tauri::command]
fn delete_note(
    vault_id: Option<String>,
    file_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    with_vault(&state, |vault| {
        vault.delete_note(vault_id.as_deref(), &file_path)
    })
}

#[tauri::command]
fn move_note(
    vault_id: Option<String>,
    old_file_path: String,
    target_folder_path: Option<String>,
    state: State<'_, AppState>,
) -> Result<NoteDocument, String> {
    with_vault(&state, |vault| {
        vault.move_note(
            vault_id.as_deref(),
            &old_file_path,
            target_folder_path.as_deref(),
        )
    })
}

#[tauri::command]
fn upsert_synced_note(
    payload: UpsertSyncedNotePayload,
    state: State<'_, AppState>,
) -> Result<NoteDocument, String> {
    with_vault(&state, |vault| vault.upsert_synced_note(payload))
}

#[tauri::command]
fn load_yjs_state(
    vault_id: Option<String>,
    note_id: String,
    state: State<'_, AppState>,
) -> Result<Option<YjsPersistedState>, String> {
    with_vault(&state, |vault| {
        vault.load_yjs_state(vault_id.as_deref(), &note_id)
    })
}

#[tauri::command]
fn save_yjs_state(
    payload: SaveYjsStatePayload,
    state: State<'_, AppState>,
) -> Result<(), String> {
    with_vault(&state, |vault| vault.save_yjs_state(payload))
}

#[tauri::command]
fn sync_paths(paths: Vec<String>, state: State<'_, AppState>) -> Result<SyncPathsResult, String> {
    with_vault(&state, |vault| vault.sync_paths(&paths))
}

#[tauri::command]
fn store_auth_token(account: String, token: String) -> Result<(), String> {
    credentials::store_auth_token(&account, &token)
}

#[tauri::command]
fn load_auth_token(account: String) -> Result<Option<String>, String> {
    credentials::load_auth_token(&account)
}

#[tauri::command]
fn delete_auth_token(account: String) -> Result<(), String> {
    credentials::delete_auth_token(&account)
}

#[tauri::command]
fn fetch_url_html(url: String) -> Result<String, String> {
    clipper::fetch_url_html(&url)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            google::google_login,
            open_vault,
            list_notes,
            list_note_documents,
            read_note,
            create_note,
            save_note,
            delete_note,
            move_note,
            upsert_synced_note,
            search_notes,
            get_backlinks,
            list_note_metadata,
            list_folders,
            update_note_metadata,
            save_attachment,
            read_attachment_bytes,
            restore_attachment,
            list_attachments,
            rename_note,
            load_yjs_state,
            save_yjs_state,
            sync_paths,
            store_auth_token,
            load_auth_token,
            delete_auth_token,
            fetch_url_html,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests;

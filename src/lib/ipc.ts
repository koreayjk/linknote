import { invoke } from '@tauri-apps/api/core';
import type {
  AttachmentRecord,
  BacklinkItem,
  CreateNotePayload,
  NoteDocument,
  NoteMeta,
  NoteMetadataRecord,
  RenameNoteResult,
  SaveAttachmentPayload,
  SaveNotePayload,
  SaveNoteResult,
  SaveYjsStatePayload,
  SearchResult,
  SyncPathsResult,
  UpdateNoteMetadataPayload,
  UpsertSyncedNotePayload,
  VaultInfo,
  YjsPersistedState,
} from '../types';

export const ipc = {
  openVault: (rootPath: string) =>
    invoke<VaultInfo>('open_vault', { rootPath }),

  listNotes: () => invoke<NoteMeta[]>('list_notes'),

  listNoteDocuments: () => invoke<NoteDocument[]>('list_note_documents'),

  readNote: (filePath: string) =>
    invoke<NoteDocument>('read_note', { filePath }),

  createNote: (payload: CreateNotePayload) =>
    invoke<NoteDocument>('create_note', { payload }),

  saveNote: (payload: SaveNotePayload) =>
    invoke<SaveNoteResult>('save_note', { payload }),

  searchNotes: (query: string, limit = 30, offset = 0, after?: SearchResult) =>
    invoke<SearchResult[]>('search_notes', { query, limit, offset, after }),

  getBacklinks: (noteId: string) =>
    invoke<BacklinkItem[]>('get_backlinks', { noteId }),

  listNoteMetadata: (folderPath?: string | null) =>
    invoke<NoteMetadataRecord[]>('list_note_metadata', {
      folderPath: folderPath ?? null,
    }),

  listFolders: () => invoke<string[]>('list_folders'),

  updateNoteMetadata: (payload: UpdateNoteMetadataPayload) =>
    invoke<NoteMetadataRecord>('update_note_metadata', { payload }),

  saveAttachment: (payload: SaveAttachmentPayload) =>
    invoke<AttachmentRecord>('save_attachment', { payload }),

  readAttachmentBytes: (relPath: string, vaultId: string) =>
    invoke<number[]>('read_attachment_bytes', { relPath, vaultId }),
  restoreAttachment: (payload: SaveAttachmentPayload) =>
    invoke<AttachmentRecord>('restore_attachment', { payload }),

  listAttachments: (folderPath?: string | null) =>
    invoke<AttachmentRecord[]>('list_attachments', {
      folderPath: folderPath ?? null,
    }),

  renameNote: (
    oldFilePath: string,
    newTitle: string,
    vaultId?: string | null
  ) =>
    invoke<RenameNoteResult>('rename_note', {
      vaultId: vaultId ?? null,
      oldFilePath,
      newTitle,
    }),

  deleteNote: (filePath: string, vaultId?: string | null) =>
    invoke<void>('delete_note', {
      vaultId: vaultId ?? null,
      filePath,
    }),

  moveNote: (
    oldFilePath: string,
    targetFolderPath: string | null,
    vaultId?: string | null
  ) =>
    invoke<NoteDocument>('move_note', {
      vaultId: vaultId ?? null,
      oldFilePath,
      targetFolderPath,
    }),

  upsertSyncedNote: (payload: UpsertSyncedNotePayload) =>
    invoke<NoteDocument>('upsert_synced_note', { payload }),

  loadYjsState: (noteId: string, vaultId?: string | null) =>
    invoke<YjsPersistedState | null>('load_yjs_state', {
      vaultId: vaultId ?? null,
      noteId,
    }),

  saveYjsState: (payload: SaveYjsStatePayload) =>
    invoke<void>('save_yjs_state', { payload }),

  syncPaths: (paths: string[]) =>
    invoke<SyncPathsResult>('sync_paths', { paths }),

  storeAuthToken: (account: string, token: string) =>
    invoke<void>('store_auth_token', { account, token }),

  loadAuthToken: (account: string) =>
    invoke<string | null>('load_auth_token', { account }),

  deleteAuthToken: (account: string) =>
    invoke<void>('delete_auth_token', { account }),

  fetchUrlHtml: (url: string) =>
    invoke<string>('fetch_url_html', { url }),
};

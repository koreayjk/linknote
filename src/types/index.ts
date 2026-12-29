export type FolderSyncMode = 'local_only' | 'cloud_private' | 'cloud_shared';

export type NoteStatus = '대기' | '진행중' | '완료';

export interface FolderSyncConfig {
  folderPath: string;
  syncMode: FolderSyncMode;
  spaceId: string | null;
  folderId?: string | null;
  role?: 'reader' | 'editor' | 'admin';
  /** True when the user explicitly opted this folder out of auto-sync ("이 기기에만 보관"). */
  excluded?: boolean;
  /** Preserves the remote spaceId this folder synced with prior to exclusion (H-08 cleanup). */
  previousSpaceId?: string | null;
  /** Non-null when excluded via an ancestor folder (computed at lookup time). */
  excludedByAncestor?: string | null;
  updatedAt: number;
}

export interface VaultInfo {
  vaultId: string;
  rootPath: string;
  noteCount: number;
}

export interface NoteMeta {
  id: string;
  filePath: string;
  title: string;
  contentHash: string;
  updatedAt: number;
}

export interface NoteDocument extends NoteMeta {
  content: string;
}

export interface NoteMetadataRecord {
  noteId: string;
  filePath: string;
  folderPath: string;
  title: string;
  status: NoteStatus;
  dueDate: string | null;
  assignee: string | null;
  tags: string[];
  updatedAt: number;
  contentHash: string;
}

export interface SyncPathsResult {
  updated: NoteDocument[];
  removedPaths: string[];
}

export interface CreateNotePayload {
  vaultId?: string | null;
  folderPath?: string | null;
  title: string;
  content?: string | null;
}

export interface UpdateNoteMetadataPayload {
  vaultId?: string | null;
  filePath: string;
  title?: string;
  status?: NoteStatus;
  dueDate?: string | null;
  assignee?: string | null;
  tags?: string[];
  expectedHash?: string | null;
}

export interface SearchResult {
  noteId: string;
  title: string;
  filePath: string;
  snippet: string;
  rank: number;
}

export interface BacklinkItem {
  sourceNoteId: string;
  sourceTitle: string;
  sourceFilePath: string;
  targetText: string;
  position: number;
}

export interface SaveNotePayload {
  vaultId?: string | null;
  filePath: string;
  title?: string | null;
  content: string;
  expectedHash?: string | null;
}

export interface SaveNoteResult {
  note: NoteMeta;
  conflict: boolean;
}

export interface AttachmentRecord {
  id: string;
  noteId: string | null;
  relPath: string;
  markdownLink: string;
  folderPath: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  ocrStatus: 'pending' | 'processing' | 'done' | 'failed' | 'skipped';
  ocrText: string;
  updatedAt: number;
}

export interface SaveAttachmentPayload {
  vaultId?: string | null;
  noteFilePath: string;
  fileName: string;
  bytes: number[];
}

export interface RenameNoteResult {
  note: NoteMeta;
  updatedBacklinkCount: number;
}

export interface YjsPersistedState {
  noteId: string;
  stateBlob: number[];
  lastExportedHash: string | null;
  updatedAt: number;
}

export interface SaveYjsStatePayload {
  vaultId?: string | null;
  noteId: string;
  stateBlob: number[];
  lastExportedHash?: string | null;
}

export interface UpsertSyncedNotePayload {
  vaultId?: string | null;
  id: string;
  filePath: string;
  title: string;
  content: string;
  status: NoteStatus;
  dueDate?: string | null;
  assignee?: string | null;
  tags?: string[];
  updatedAt: number;
  expectedHash?: string | null;
}

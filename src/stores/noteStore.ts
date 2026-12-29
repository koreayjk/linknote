import { replaceLeadingTitleHeading } from '../features/database/leadingTitleHeading';
import { pendingChange, publishLocal, recordChange, stageDeletion } from './manifestChanges';
import { rememberAttachmentHashes, scheduleAttachmentSync } from '../features/sync/attachmentQueue';
import { create } from 'zustand';
import {
  deriveFolderPath,
  type NoteMetadataRecord,
} from '../features/database/frontmatterProps';
import {
  computeBacklinks,
  resolveNoteByTarget,
  type BacklinkWithContext,
} from '../features/links/wikiLinkParser';
import {
  normalizeFolderPath,
  registerLogoutCleanup,
  useFolderSyncStore,
} from '../features/sync/folderSyncStore';
import { MAX_TRASH_ITEMS_PER_VAULT, useTrashAndHistoryStore } from '../features/history/trashAndHistoryStore';
import {
  ensureRemoteFolderOnServer,
  spaceManifestManager,
  type ManifestNoteRecord,
} from '../features/sync/spaceManifest';
import {
  detectExternalDiskConflict,
  requestWsTicket,
  syncManager,
  type YjsMetadataPatch,
  type YjsNoteSession,
} from '../features/sync/yjsBridge';
import { DEFAULT_TEMPLATES } from '../features/templates/defaultTemplates';
import { renderTemplate, type NoteTemplate } from '../features/templates/templateEngine';
import { useTemplateStore } from '../features/templates/templateStore';
import {
  SaveConflictError,
  VaultMismatchError,
  getSavedVaultPath,
  vaultAdapter,
} from '../lib/vaultAdapter';
import type { NoteDocument, UpdateNoteMetadataPayload } from '../types';
import {
  clearNoteMutationQueues,
  enqueueNoteMutation,
  flushPendingEditorSave,
  registerEditorFlusher,
} from './noteSaveQueue';
import {
  applySecondaryVaultSyncGuard,
  buildManifestRecord,
  buildRemoteMetadataDiff,
  folderInScope,
  loadCustomFolders,
  mergeFoldersWithCustom,
  noteInFolderScope,
  resolveTargetSpaceForCloudCleanup,
  saveCustomFolders,
} from './vaultSyncHelpers';

export { flushPendingEditorSave, registerEditorFlusher };

const READ_ONLY_NOTE_MESSAGE =
  '읽기 전용 공유 폴더의 노트는 직접 수정할 수 없습니다. "내 노트로 사본 만들기"로 복사본을 만들어 편집해 주세요.';

let vaultSwitchEpoch = 0;
let manifestReconcileChain: Promise<void> = Promise.resolve();
/** Tracks notes whose current disk contentHash came directly from SpaceManifest (not an offline divergence). */
const manifestSyncedHashes = new Map<string, string>();
/** Tracks synced-folder notes edited locally while the SpaceManifest WebSocket was disconnected. */
const offlineDirtyNoteIds = new Set<string>();

registerLogoutCleanup(() => {
  spaceManifestManager.disconnectAll();
  syncManager.disconnectAll();
  manifestSyncedHashes.clear();
  offlineDirtyNoteIds.clear();
  clearNoteMutationQueues();
});

function isNoteSyncedReadOnly(vaultId: string | null, note: NoteDocument): boolean {
  if (!vaultId) return false;
  const syncStore = useFolderSyncStore.getState();
  if (syncStore.isNoteExcluded(note.id, vaultId)) return false;
  const cfg = syncStore.getFolderConfig(deriveFolderPath(note.filePath), vaultId);
  return cfg.syncMode !== 'local_only' && cfg.role === 'reader';
}

async function tryFlushEditorBeforeTransition(
  setConflict: (msg: string) => void
): Promise<boolean> {
  try {
    await flushPendingEditorSave();
    return true;
  } catch (err) {
    const detail = err instanceof Error ? err.message : '알 수 없는 오류';
    setConflict(`저장되지 않은 변경사항이 있어 작업을 중단했습니다: ${detail}`);
    return false;
  }
}

interface NoteState {
  vaultId: string | null;
  vaultPath: string;
  vaultReady: boolean;
  notes: NoteDocument[];
  metadataRecords: NoteMetadataRecord[];
  folders: string[];
  selectedFolder: string | null;
  activeNoteId: string | null;
  templates: NoteTemplate[];
  backlinks: BacklinkWithContext[];
  isSaving: boolean;
  lastSavedAt: number | null;
  conflictMessage: string | null;
  quickOpenVisible: boolean;

  isNoteReadOnly: (noteId: string) => boolean;
  duplicateNoteAsLocalCopy: (noteId: string) => Promise<NoteDocument | null>;
  initVault: (rootPath?: string) => Promise<void>;
  refreshIndexState: () => Promise<void>;
  refreshChangedPaths: (paths: string[]) => Promise<void>;
  chooseVaultFolder: () => Promise<void>;
  createFolder: (folderName: string) => string | null;
  deleteFolder: (folderPath: string) => Promise<void>;
  moveNoteToFolder: (noteId: string, targetFolderPath: string | null) => Promise<void>;
  setSelectedFolder: (folderPath: string | null) => void;
  clearConflict: () => void;
  selectNote: (noteId: string) => Promise<void>;
  createNote: (
    title?: string,
    initialContent?: string,
    folderPath?: string | null,
    localOnly?: boolean
  ) => Promise<NoteDocument>;
  deleteNote: (noteId: string, expectedFilePath?: string) => Promise<void>;
  saveNoteContent: (noteId: string, content: string, title?: string) => Promise<void>;
  updateActiveContent: (content: string, title?: string) => Promise<void>;
  updateMetadata: (
    noteId: string,
    patch: Omit<UpdateNoteMetadataPayload, 'filePath' | 'expectedHash' | 'vaultId'>,
    propagateError?: boolean
  ) => Promise<void>;
  applyRemoteNoteChange: (params: {
    vaultId: string;
    noteId: string;
    remoteContent: string;
    remoteMeta: YjsMetadataPatch;
    divergedLocal?: string | null;
    session?: YjsNoteSession | null;
    boundEpoch?: number;
  }) => Promise<void>;
  renameActiveNote: (newTitle: string, flushedNoteId?: string) => Promise<number>;
  openOrCreateWikiLink: (targetText: string) => Promise<NoteDocument>;
  linkMentionInNote: (
    sourceNoteId: string,
    matchedText: string,
    targetTitle: string
  ) => Promise<void>;
  applyTemplateToNewNote: (templateId: string, customTitle?: string) => Promise<NoteDocument>;
  setQuickOpenVisible: (visible: boolean) => void;
  toggleNoteExcluded: (
    noteId: string,
    excluded: boolean,
    options?: { removeCloudCopy?: boolean }
  ) => Promise<void>;
  toggleFolderExcluded: (
    folderPath: string,
    excluded: boolean,
    options?: { removeCloudCopies?: boolean }
  ) => Promise<void>;
  removeCloudCopyForNote: (noteId: string) => Promise<{ syncedToServer: boolean }>;
  removeCloudCopiesForFolder: (
    folderPath: string
  ) => Promise<{ removedCount: number; syncedToServer: boolean }>;
  setFolderCloudMode: (
    folderPath: string,
    mode: 'cloud_private' | 'cloud_shared'
  ) => Promise<void>;
  reconnectSyncNow: () => Promise<void>;
  handleSyncLogout: () => Promise<void>;
  syncActiveManifests: () => Promise<void>;
  reconcileSpaceManifest: (params: {
    vaultId: string;
    spaceId: string;
    entries: ManifestNoteRecord[];
    isInitial: boolean;
    changedIds?: ReadonlySet<string>;
    fromCache?: boolean;
    boundEpoch?: number;
  }) => Promise<void>;
}

async function ensureSyncedNoteSession(params: {
  vaultId: string;
  epoch: number;
  note: NoteDocument;
  readOnly?: boolean;
  getCurrentVaultId: () => string | null;
}): Promise<YjsNoteSession | null> {
  const existing = syncManager.getSession(params.vaultId, params.note.id);
  if (existing && !existing.isDisposed) {
    if (params.readOnly !== undefined) existing.setReadOnly(params.readOnly);
    return existing;
  }

  const persisted = await vaultAdapter.loadYjsState(params.note.id, params.vaultId);
  if (
    params.epoch !== vaultSwitchEpoch ||
    params.getCurrentVaultId() !== params.vaultId
  ) {
    return null;
  }

  const manifestTrusted =
    manifestSyncedHashes.get(`${params.vaultId}:${params.note.id}`) ===
    params.note.contentHash;

  return syncManager.getOrCreateSession({
    vaultId: params.vaultId,
    noteId: params.note.id,
    readOnly: params.readOnly,
    persistedState: persisted ? new Uint8Array(persisted.stateBlob) : null,
    pendingDiskContent: manifestTrusted ? null : params.note.content,
    lastExportedHash: persisted?.lastExportedHash ?? params.note.contentHash,
    onPersist: (stateBlob, lastHash) => {
      if (
        params.epoch !== vaultSwitchEpoch ||
        params.getCurrentVaultId() !== params.vaultId
      ) {
        return;
      }
      void vaultAdapter
        .saveYjsState({
          vaultId: params.vaultId,
          noteId: params.note.id,
          stateBlob: Array.from(stateBlob),
          lastExportedHash: lastHash,
        })
        .catch((err) => {
          if (params.epoch !== vaultSwitchEpoch || params.getCurrentVaultId() !== params.vaultId) return;
          useNoteStore.setState({
            conflictMessage: err instanceof Error ? err.message : '공동 편집 상태 저장 실패',
          });
        });
    },
  });
}

export const useNoteStore = create<NoteState>((set, get) => ({
  vaultId: null,
  vaultPath: '~/Documents/LinkNote-Demo',
  vaultReady: false,
  notes: [],
  metadataRecords: [],
  folders: [],
  selectedFolder: null,
  activeNoteId: null,
  templates: DEFAULT_TEMPLATES,
  backlinks: [],
  isSaving: false,
  lastSavedAt: null,
  conflictMessage: null,
  quickOpenVisible: false,

  isNoteReadOnly: (noteId: string) => {
    const { vaultId, notes } = get();
    const target = notes.find((n) => n.id === noteId);
    if (!target) return false;
    return isNoteSyncedReadOnly(vaultId, target);
  },

  duplicateNoteAsLocalCopy: async (noteId: string) => {
    const { vaultId, notes } = get();
    const target = notes.find((n) => n.id === noteId);
    if (!target || !vaultId) return null;

    return get().createNote(`${target.title} (내 사본)`, target.content, '', true);
  },

  initVault: async (rootPath?: string) => {
    // H-05 Fix: Flush pending editor autosave before switching Vaults; abort switch if save fails!
    if (get().vaultReady) {
      const ok = await tryFlushEditorBeforeTransition((conflictMessage) =>
        set({ isSaving: false, conflictMessage })
      );
      if (!ok) return;
    }

    // Critical 04 Fix: Tear down all active WebSockets/Yjs sessions and invalidate
    // in-flight async operations BEFORE switching to the new Vault.
    const myEpoch = ++vaultSwitchEpoch;
    syncManager.switchVault(null);
    spaceManifestManager.switchVault(null);
    manifestSyncedHashes.clear();
    offlineDirtyNoteIds.clear();
    clearNoteMutationQueues();
    useFolderSyncStore.getState().setActiveVaultId(null);
    useFolderSyncStore.getState().setSyncStatus('offline');

    if (vaultAdapter.isTauri()) {
      const targetPath = rootPath ?? getSavedVaultPath();
      if (!targetPath) {
        if (myEpoch !== vaultSwitchEpoch) return;
        set({
          vaultId: null,
          vaultPath: 'Vault 폴더를 선택하세요',
          vaultReady: false,
          notes: [],
          metadataRecords: [],
          folders: [],
          selectedFolder: null,
          activeNoteId: null,
          backlinks: [],
        });
        return;
      }
      try {
        const { info, notes } = await vaultAdapter.openVault(targetPath);
        if (myEpoch !== vaultSwitchEpoch) return;
        const [metadataRecords, derivedFolders] = await Promise.all([
          vaultAdapter.listNoteMetadata(null, notes),
          vaultAdapter.listFolders(notes),
        ]);
        const folders = mergeFoldersWithCustom(info.vaultId, derivedFolders);
        if (myEpoch !== vaultSwitchEpoch) return;

        syncManager.switchVault(info.vaultId);
        spaceManifestManager.switchVault(info.vaultId);
        useFolderSyncStore.getState().setActiveVaultId(info.vaultId);
        applySecondaryVaultSyncGuard(info.vaultId, info.rootPath);
        void useFolderSyncStore.getState().hydrateAuthToken();
        const first = notes[0] ?? null;
        set({
          vaultId: info.vaultId,
          vaultPath: info.rootPath,
          vaultReady: true,
          notes,
          metadataRecords,
          folders,
          selectedFolder: null,
          activeNoteId: first?.id ?? null,
          backlinks: first ? computeBacklinks(first, notes) : [],
          conflictMessage: null,
        });
        void get().syncActiveManifests();
        if (first) get().selectNote(first.id);
      } catch {
        if (myEpoch !== vaultSwitchEpoch) return;
        set({
          vaultId: null,
          vaultPath: 'Vault 폴더를 선택하세요',
          vaultReady: false,
          notes: [],
          metadataRecords: [],
          folders: [],
          selectedFolder: null,
          activeNoteId: null,
          backlinks: [],
        });
      }
      return;
    }

    const { info, notes } = await vaultAdapter.openVault(
      rootPath ?? '~/Documents/LinkNote-Demo'
    );
    if (myEpoch !== vaultSwitchEpoch) return;
    const [metadataRecords, derivedFolders] = await Promise.all([
      vaultAdapter.listNoteMetadata(null, notes),
      vaultAdapter.listFolders(notes),
    ]);
    const folders = mergeFoldersWithCustom(info.vaultId, derivedFolders);
    if (myEpoch !== vaultSwitchEpoch) return;

    syncManager.switchVault(info.vaultId);
    spaceManifestManager.switchVault(info.vaultId);
    useFolderSyncStore.getState().setActiveVaultId(info.vaultId);
    applySecondaryVaultSyncGuard(info.vaultId, info.rootPath);
    void useFolderSyncStore.getState().hydrateAuthToken();
    const first = notes[0] ?? null;
    set({
      vaultId: info.vaultId,
      vaultPath: info.rootPath,
      vaultReady: true,
      notes,
      metadataRecords,
      folders,
      selectedFolder: null,
      activeNoteId: first?.id ?? null,
      backlinks: first ? computeBacklinks(first, notes) : [],
      conflictMessage: null,
    });
    void get().syncActiveManifests();
    if (first) get().selectNote(first.id);
  },

  refreshIndexState: async () => {
    const { vaultId, vaultPath, vaultReady, activeNoteId } = get();
    if (!vaultReady || !vaultId) return;
    const myEpoch = vaultSwitchEpoch;
    const { info, notes } = await vaultAdapter.openVault(vaultPath);
    if (myEpoch !== vaultSwitchEpoch || info.vaultId !== vaultId) return;
    const [metadataRecords, derivedFolders] = await Promise.all([
      vaultAdapter.listNoteMetadata(null, notes),
      vaultAdapter.listFolders(notes),
    ]);
    const folders = mergeFoldersWithCustom(info.vaultId, derivedFolders);
    if (myEpoch !== vaultSwitchEpoch || get().vaultId !== vaultId) return;
    const active = notes.find((n) => n.id === activeNoteId) ?? notes[0] ?? null;
    set({
      notes,
      metadataRecords,
      folders,
      activeNoteId: active?.id ?? null,
      backlinks: active ? computeBacklinks(active, notes) : [],
    });
  },

  refreshChangedPaths: async (paths: string[]) => {
    const { vaultId, vaultReady } = get();
    if (!vaultReady || !vaultId) return;
    if (!paths || paths.length === 0) {
      await get().refreshIndexState();
      return;
    }

    const myEpoch = vaultSwitchEpoch;
    const result = await vaultAdapter.syncPaths(paths);
    if (myEpoch !== vaultSwitchEpoch || get().vaultId !== vaultId) return;

    const removedSet = new Set(result.removedPaths);
    const updatedByPath = new Map(result.updated.map((doc) => [doc.filePath, doc]));
    const updatedById = new Map(result.updated.map((doc) => [doc.id, doc]));

    const nextNotes: NoteDocument[] = [];
    const seenIds = new Set<string>();
    for (const existing of get().notes) {
      if (removedSet.has(existing.filePath)) continue;
      const replacement = updatedById.get(existing.id) ?? updatedByPath.get(existing.filePath);
      if (replacement) {
        if (!seenIds.has(replacement.id)) {
          nextNotes.push(replacement);
          seenIds.add(replacement.id);
        }
      } else {
        nextNotes.push(existing);
        seenIds.add(existing.id);
      }
    }
    for (const doc of result.updated) {
      if (!seenIds.has(doc.id)) {
        nextNotes.unshift(doc);
        seenIds.add(doc.id);
      }
    }

    const [metadataRecords, derivedFolders] = await Promise.all([
      vaultAdapter.listNoteMetadata(null, nextNotes),
      vaultAdapter.listFolders(nextNotes),
    ]);
    const folders = mergeFoldersWithCustom(vaultId, derivedFolders);
    if (myEpoch !== vaultSwitchEpoch || get().vaultId !== vaultId) return;

    const currentActiveId = get().activeNoteId;
    const active = nextNotes.find((n) => n.id === currentActiveId) ?? nextNotes[0] ?? null;
    set({
      notes: nextNotes,
      metadataRecords,
      folders,
      activeNoteId: active?.id ?? null,
      backlinks: active ? computeBacklinks(active, nextNotes) : [],
    });
  },

  chooseVaultFolder: async () => {
    // H-05 Fix: Verify pending edits can be flushed before opening directory picker
    if (get().vaultReady) {
      const ok = await tryFlushEditorBeforeTransition((conflictMessage) =>
        set({ isSaving: false, conflictMessage })
      );
      if (!ok) return;
    }
    const picked = await vaultAdapter.pickVaultDirectory();
    if (!picked) return;
    await get().initVault(picked);
  },

  createFolder: (folderName: string) => {
    const vaultId = get().vaultId;
    if (!vaultId) return null;
    const clean = normalizeFolderPath(folderName.replace(/[\\:*?"<>|]/g, '-'));
    if (!clean) return null;
    const existingCustom = loadCustomFolders(vaultId);
    if (!existingCustom.includes(clean)) {
      saveCustomFolders(vaultId, [...existingCustom, clean]);
    }
    const folders = mergeFoldersWithCustom(vaultId, get().folders);
    set({ folders, selectedFolder: clean });
    return clean;
  },

  deleteFolder: async (folderPath) => {
    const { vaultId, folders, notes } = get();
    const epoch = vaultSwitchEpoch;
    const path = normalizeFolderPath(folderPath);
    if (!vaultId || !path) throw new Error('삭제할 폴더를 확인해 주세요.');

    const scope = (candidate: string) => folderInScope(candidate, path);
    const targets = notes.filter(note => noteInFolderScope(note.filePath, path));
    const targetFolders = folders.filter(scope);
    if (!targets.length && !targetFolders.length) throw new Error('폴더를 찾을 수 없습니다.');

    const sync = useFolderSyncStore.getState();
    const containsReadOnlyFolder = [path, ...targetFolders].some(folder => {
      const config = sync.getFolderConfig(folder, vaultId);
      return config.syncMode !== 'local_only' && config.role === 'reader';
    });
    if (containsReadOnlyFolder || targets.some(note => isNoteSyncedReadOnly(vaultId, note))) {
      throw new Error('읽기 전용 폴더나 노트가 있어 삭제할 수 없습니다.');
    }

    const trashCount = useTrashAndHistoryStore.getState().getVaultTrash(vaultId).length;
    if (targets.length && targets.length + trashCount > MAX_TRASH_ITEMS_PER_VAULT) {
      throw new Error('휴지통에 모든 노트를 보관할 공간이 없습니다. 휴지통에서 필요한 노트를 먼저 복원해 주세요.');
    }

    let removed = 0;
    const checkVault = () => {
      if (get().vaultId !== vaultId || vaultSwitchEpoch !== epoch) {
        throw new Error('보관함이 변경되었습니다.');
      }
    };

    try {
      for (const note of targets) {
        checkVault();
        const current = get().notes.find(candidate => candidate.id === note.id);
        if (!current) continue;
        if (current.filePath !== note.filePath) throw new Error('노트 위치가 변경되었습니다.');
        await get().deleteNote(note.id, note.filePath);
        checkVault();
        if (get().notes.some(candidate => candidate.id === note.id)) {
          throw new Error(get().conflictMessage || '노트를 휴지통으로 보내지 못했습니다.');
        }
        removed++;
      }
      checkVault();
      if (get().notes.some(note => noteInFolderScope(note.filePath, path))) {
        throw new Error('폴더에 새 노트가 추가되었습니다.');
      }
      saveCustomFolders(vaultId, loadCustomFolders(vaultId).filter(folder => !scope(folder)), true);
      const current = get();
      set({
        folders: current.folders.filter(folder => !scope(folder)),
        selectedFolder: current.selectedFolder && scope(current.selectedFolder)
          ? null
          : current.selectedFolder,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '폴더를 삭제하지 못했습니다.';
      throw new Error(removed ? `노트 ${removed}개를 휴지통으로 보낸 뒤 중단했습니다. ${message}` : message);
    }
  },

  moveNoteToFolder: async (noteId: string, targetFolderPath: string | null) => {
    const { notes, vaultId } = get();
    const initialTarget = notes.find((n) => n.id === noteId);
    if (!initialTarget || !vaultId) return;

    const cleanTarget = normalizeFolderPath(targetFolderPath ?? '');
    const oldFolder = normalizeFolderPath(deriveFolderPath(initialTarget.filePath));
    if (oldFolder === cleanTarget) return;

    // M-09 Fix: Block moving out of or into a read-only shared folder
    const syncStore = useFolderSyncStore.getState();
    const newCfg = syncStore.getFolderConfig(cleanTarget, vaultId);
    if (
      isNoteSyncedReadOnly(vaultId, initialTarget) ||
      (newCfg.syncMode !== 'local_only' && newCfg.role === 'reader')
    ) {
      set({ conflictMessage: READ_ONLY_NOTE_MESSAGE });
      return;
    }

    // H-05 Fix: Abort move if pending editor save fails
    const ok = await tryFlushEditorBeforeTransition((conflictMessage) =>
      set({ isSaving: false, conflictMessage })
    );
    if (!ok) return;

    const target = get().notes.find((n) => n.id === noteId);
    if (!target || get().vaultId !== vaultId) return;

    const oldCfg = syncStore.getFolderConfig(oldFolder, vaultId);
    const noteExcluded = syncStore.isNoteExcluded(target.id, vaultId);

    const epoch = vaultSwitchEpoch;
    const previousSpace = !noteExcluded && oldCfg.syncMode !== 'local_only' &&
      oldCfg.role !== 'reader' && (newCfg.syncMode === 'local_only' || newCfg.spaceId !== oldCfg.spaceId)
      ? oldCfg.spaceId : null;
    let rollback: (() => void) | undefined;
    let moved: NoteDocument;
    try {
      if (previousSpace) rollback = stageDeletion(vaultId, previousSpace, target.id);
      moved = await vaultAdapter.moveNote(target.filePath, cleanTarget || null, vaultId);
    } catch (err) {
      rollback?.();
      if (epoch === vaultSwitchEpoch) set({ conflictMessage: '이동 실패: ' + String(err) });
      return;
    }
    if (epoch !== vaultSwitchEpoch || get().vaultId !== vaultId) return;
    syncManager.disconnectNote(vaultId, target.id);
    if (noteExcluded && target.id !== moved.id) syncStore.setNoteExcluded(moved.id, true, vaultId);
    let nextNotes = get().notes.filter(n => n.id !== moved.id || n.id === target.id)
      .map(n => n.id === target.id ? moved : n);
    if (!nextNotes.some(n => n.id === moved.id)) nextNotes.push(moved);
    const [metadataRecords, derivedFolders] = await Promise.all([
      vaultAdapter.listNoteMetadata(null, nextNotes),
      vaultAdapter.listFolders(nextNotes),
    ]);
    if (epoch !== vaultSwitchEpoch || get().vaultId !== vaultId) return;
    // The adapter rewrites inbound links as part of the move. Reload only
    // affected bodies and hashes, so the next edit does not see a stale hash.
    const before = new Map(nextNotes.map(n => [n.id, n]));
    const rewritten: NoteDocument[] = [];
    for (const m of metadataRecords) {
      const prior = before.get(m.noteId);
      if (prior && prior.id !== moved.id && prior.contentHash !== m.contentHash) {
        const doc = await vaultAdapter.readNote(m.filePath);
        if (epoch !== vaultSwitchEpoch || get().vaultId !== vaultId) return;
        rewritten.push(doc);
      }
    }
    const updates = new Map(rewritten.map(n => [n.id, n]));
    nextNotes = nextNotes.map(n => updates.get(n.id) ?? n);
    const folders = mergeFoldersWithCustom(vaultId, derivedFolders);
    const activeNoteId = get().activeNoteId === target.id ? moved.id : get().activeNoteId;
    const active = nextNotes.find((n) => n.id === activeNoteId) ?? null;

    set({
      activeNoteId,
      notes: nextNotes,
      metadataRecords,
      folders,
      lastSavedAt: moved.updatedAt,
      backlinks: active ? computeBacklinks(active, nextNotes) : get().backlinks,
    });

    if (!noteExcluded) {
      if (previousSpace) {
        spaceManifestManager.getOrCreateSession(previousSpace).markDeleted({
          id: target.id,
          filePath: target.filePath,
          folderPath: oldFolder,
          title: target.title,
        });
      }

      if (newCfg.syncMode !== 'local_only' && newCfg.spaceId && newCfg.role !== 'reader') {
        const movedMeta = metadataRecords.find((m) => m.noteId === moved.id) ?? null;
        publishLocal(vaultId, newCfg.spaceId, buildManifestRecord(moved, movedMeta));
        manifestSyncedHashes.set(`${vaultId}:${moved.id}`, moved.contentHash);
        void get().syncActiveManifests();
      }
    }

    for (const doc of rewritten) {
      const cfg = syncStore.getFolderConfig(deriveFolderPath(doc.filePath), vaultId);
      if (cfg.spaceId && cfg.syncMode !== 'local_only' && cfg.role !== 'reader' &&
          !syncStore.isNoteExcluded(doc.id, vaultId)) {
        publishLocal(vaultId, cfg.spaceId,
          buildManifestRecord(doc, metadataRecords.find(m => m.noteId === doc.id)));
      }
    }
    if (activeNoteId === moved.id) {
      get().selectNote(moved.id);
    }
  },

  setSelectedFolder: (folderPath: string | null) => set({ selectedFolder: folderPath }),

  deleteNote: async (noteId, expectedFilePath) => {
    const initialState = get();
    const initialEpoch = vaultSwitchEpoch;
    const initialTarget = initialState.notes.find((n) => n.id === noteId);
    if (!initialTarget || !initialState.vaultId) return;

    // M-09 Fix: Block deletion on read-only shared notes
    if (isNoteSyncedReadOnly(initialState.vaultId, initialTarget)) {
      set({ conflictMessage: READ_ONLY_NOTE_MESSAGE });
      return;
    }

    // H-05 Fix: Flush pending edits before deletion; abort deletion if disk save fails
    const ok = await tryFlushEditorBeforeTransition((conflictMessage) =>
      set({ isSaving: false, conflictMessage })
    );
    if (!ok) return;

    // M-02 Fix: Re-read `notes` AFTER flushing so the latest flushed content is preserved in Trash!
    const { notes, vaultId, activeNoteId } = get();
    const target = notes.find((n) => n.id === noteId);
    if (!target || !vaultId || vaultId !== initialState.vaultId || vaultSwitchEpoch !== initialEpoch) return;
    if (expectedFilePath !== undefined && target.filePath !== expectedFilePath) {
      set({ conflictMessage: '노트 위치가 변경되어 삭제를 중단했습니다.' });
      return;
    }
    if (isNoteSyncedReadOnly(vaultId, target)) {
      set({ conflictMessage: READ_ONLY_NOTE_MESSAGE });
      return;
    }

    const folderPath = deriveFolderPath(target.filePath);
    const syncStore = useFolderSyncStore.getState();
    const cfg = syncStore.getFolderConfig(folderPath, vaultId);
    const noteExcluded = syncStore.isNoteExcluded(target.id, vaultId);
    const deleteSpace = !noteExcluded && cfg.syncMode !== 'local_only' && cfg.role !== 'reader'
      ? cfg.spaceId : null;
    const trash = useTrashAndHistoryStore.getState();
    let rollback: (() => void) | undefined;
    let trashId: string | undefined;
    try {
      if (deleteSpace) rollback = stageDeletion(vaultId, deleteSpace, target.id);
      trashId = trash.moveToTrash(
        vaultId, target, noteExcluded || cfg.excluded === true,
        get().metadataRecords.find(m => m.noteId === target.id)
      ).id;
      await vaultAdapter.deleteNote(target.filePath, vaultId);
    } catch (err) {
      rollback?.();
      if (trashId) trash.removeFromTrash(trashId);
      set({ conflictMessage: err instanceof Error ? err.message : '파일 삭제 실패' });
      return;
    }
    if (get().vaultId !== vaultId) return;
    syncManager.disconnectNote(vaultId, target.id);

    if (deleteSpace) {
      const manifestSession = spaceManifestManager.getOrCreateSession(deleteSpace);
      manifestSession.markDeleted({
        id: target.id,
        filePath: target.filePath,
        folderPath,
        title: target.title,
      });
    }

    const nextNotes = get().notes.filter((n) => n.id !== noteId);
    const [metadataRecords, derivedFolders] = await Promise.all([
      vaultAdapter.listNoteMetadata(null, nextNotes),
      vaultAdapter.listFolders(nextNotes),
    ]);
    if (get().vaultId !== vaultId) return;
    const folders = mergeFoldersWithCustom(vaultId, derivedFolders);
    const nextActive =
      activeNoteId === noteId
        ? nextNotes[0] ?? null
        : nextNotes.find((n) => n.id === activeNoteId) ?? null;
    const currentSelectedFolder = get().selectedFolder;
    const nextSelectedFolder =
      currentSelectedFolder && !folders.includes(currentSelectedFolder)
        ? null
        : currentSelectedFolder;
    set({
      notes: nextNotes,
      metadataRecords,
      folders,
      selectedFolder: nextSelectedFolder,
      activeNoteId: nextActive?.id ?? null,
      backlinks: nextActive ? computeBacklinks(nextActive, nextNotes) : [],
    });
    if (deleteSpace) void get().syncActiveManifests();
    if (nextActive && activeNoteId === noteId) {
      get().selectNote(nextActive.id);
    }
  },

  clearConflict: () => set({ conflictMessage: null }),

  selectNote: async (noteId: string) => {
    const prevActiveNoteId = get().activeNoteId;
    if (prevActiveNoteId && prevActiveNoteId !== noteId) {
      if (!(await tryFlushEditorBeforeTransition(conflictMessage => set({ conflictMessage })))) return;
    }
    const { notes, vaultId } = get();
    const target = notes.find((n) => n.id === noteId);
    if (!target) return;

    if (vaultId && prevActiveNoteId && prevActiveNoteId !== target.id) {
      syncManager.deactivateNote(vaultId, prevActiveNoteId);
    }
    if (vaultId) {
      syncManager.setActiveNote(vaultId, target.id);
    }

    set({
      activeNoteId: target.id,
      backlinks: computeBacklinks(target, notes),
      conflictMessage: null,
    });

    if (!vaultId) return;
    const boundVaultId = vaultId;
    const boundEpoch = vaultSwitchEpoch;
    const folderPath = deriveFolderPath(target.filePath);
    const syncStore = useFolderSyncStore.getState();
    const cfg = syncStore.getFolderConfig(folderPath, boundVaultId);
    if (cfg.syncMode === 'local_only' || syncStore.isNoteExcluded(target.id, boundVaultId)) return;

    const isReadOnlyConfig = cfg.role === 'reader';

    void (async () => {
      const session = await ensureSyncedNoteSession({
        vaultId: boundVaultId,
        epoch: boundEpoch,
        note: target,
        readOnly: isReadOnlyConfig,
        getCurrentVaultId: () => get().vaultId,
      });
      if (!session || session.isDisposed) return;
      if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;

      let latestSyncStore = useFolderSyncStore.getState();
      if (!latestSyncStore.authToken && latestSyncStore.userEmail) {
        await latestSyncStore.hydrateAuthToken();
        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
        latestSyncStore = useFolderSyncStore.getState();
      }
      if (latestSyncStore.authToken && cfg.spaceId) {
        const folderId = cfg.folderId ?? (folderPath || 'root');
        await ensureRemoteFolderOnServer({
          serverUrl: latestSyncStore.serverUrl,
          spaceId: cfg.spaceId,
          folderPath: folderId,
          authToken: latestSyncStore.authToken,
        });
        let ticketRes: {
          ticket: string;
          expiresAt: number;
          role: 'reader' | 'editor' | 'admin';
        };
        try {
          ticketRes = await requestWsTicket({
            serverUrl: latestSyncStore.serverUrl,
            spaceId: cfg.spaceId,
            folderId,
            docId: target.id,
            authToken: latestSyncStore.authToken,
          });
        } catch {
          if (boundEpoch === vaultSwitchEpoch && get().vaultId === boundVaultId) {
            latestSyncStore.setSyncStatus('offline');
          }
          return;
        }
        if (session.isDisposed || boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) {
          return;
        }

        const effectiveReadOnly = isReadOnlyConfig || ticketRes.role === 'reader';
        session.setReadOnly(effectiveReadOnly);
        // M-09 Fix: Reflect server-reported reader role into folder config so UI switches to read-only immediately
        if (ticketRes.role === 'reader' && cfg.role !== 'reader') {
          useFolderSyncStore
            .getState()
            .setFolderSyncMode(folderPath, cfg.syncMode, {
              vaultId: boundVaultId,
              spaceId: cfg.spaceId,
              role: 'reader',
            });
        }

        session.connectWebSocket({
          serverUrl: latestSyncStore.serverUrl,
          spaceId: cfg.spaceId,
          folderId,
          ticket: ticketRes.ticket,
          readOnly: effectiveReadOnly,
          onStatusChange: (status) => {
            if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
            useFolderSyncStore.getState().setSyncStatus(status);
          },
          onRemoteChange: (remoteContent, remoteMeta, divergedLocal) => {
            if (
              session.isDisposed ||
              boundEpoch !== vaultSwitchEpoch ||
              get().vaultId !== boundVaultId
            ) {
              return;
            }
            void get().applyRemoteNoteChange({
              vaultId: boundVaultId,
              noteId: target.id,
              remoteContent,
              remoteMeta,
              divergedLocal,
              session,
              boundEpoch,
            });
          },
        });
      }
    })();
  },

  applyRemoteNoteChange: async ({
    vaultId: boundVaultId,
    noteId,
    remoteContent,
    remoteMeta,
    divergedLocal = null,
    session = null,
    boundEpoch = vaultSwitchEpoch,
  }) =>
    enqueueNoteMutation(noteId, async () => {
      if (
        (session && session.isDisposed) ||
        boundEpoch !== vaultSwitchEpoch ||
        get().vaultId !== boundVaultId
      ) {
        return;
      }

      const latest = get().notes.find((n) => n.id === noteId);
      if (!latest) return;

      const syncStore = useFolderSyncStore.getState();
      const folderPath = deriveFolderPath(latest.filePath);

      try {
        const isTrustedManifestHash =
          manifestSyncedHashes.get(`${boundVaultId}:${latest.id}`) === latest.contentHash;

        if (
          !isTrustedManifestHash &&
          divergedLocal !== null &&
          divergedLocal.trim() !== remoteContent.trim()
        ) {
          const conflictDoc = await vaultAdapter.createNote({
            vaultId: boundVaultId,
            folderPath: folderPath || null,
            title: `${latest.title} (충돌 사본)`,
            content: divergedLocal,
          });
          syncStore.addConflict({
            noteId: latest.id,
            filePath: latest.filePath,
            conflictFilePath: conflictDoc.filePath,
            diskContent: divergedLocal,
            detectedAt: Date.now(),
          });
        }

        if (session && !isTrustedManifestHash) {
          const extConflict = detectExternalDiskConflict({
            filePath: latest.filePath,
            diskHash: latest.contentHash,
            lastExportedHash: session.lastExportedHash,
            diskContent: latest.content,
          });
          if (extConflict && latest.content.trim() !== remoteContent.trim()) {
            const conflictDoc = await vaultAdapter.createNote({
              vaultId: boundVaultId,
              folderPath: folderPath || null,
              title: `${latest.title} (충돌 사본)`,
              content: extConflict.diskContent,
            });
            syncStore.addConflict({
              noteId: latest.id,
              filePath: latest.filePath,
              conflictFilePath: conflictDoc.filePath,
              diskContent: extConflict.diskContent,
              detectedAt: Date.now(),
            });
          }
        }

        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;

        const latestMeta = get().metadataRecords.find((m) => m.noteId === latest.id);
        const contentChanged = remoteContent !== latest.content;
        const metaPatch = buildRemoteMetadataDiff(remoteMeta, latestMeta);

        if (!contentChanged && !metaPatch) {
          return;
        }

        let currentDoc: NoteDocument = latest;
        let conflictCopyCreated = false;

        if (contentChanged) {
          try {
            currentDoc = await vaultAdapter.saveNote(
              currentDoc.filePath,
              remoteMeta.title ?? undefined,
              remoteContent,
              currentDoc.id,
              currentDoc.contentHash,
              boundVaultId
            );
          } catch (err) {
            if (err instanceof SaveConflictError) {
              const diskDoc = await vaultAdapter.readNote(currentDoc.filePath);
              if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;

              if (diskDoc.content.trim() !== remoteContent.trim()) {
                const conflictDoc = await vaultAdapter.createNote({
                  vaultId: boundVaultId,
                  folderPath: folderPath || null,
                  title: `${diskDoc.title} (충돌 사본)`,
                  content: diskDoc.content,
                });
                conflictCopyCreated = true;
                syncStore.addConflict({
                  noteId: diskDoc.id,
                  filePath: diskDoc.filePath,
                  conflictFilePath: conflictDoc.filePath,
                  diskContent: diskDoc.content,
                  detectedAt: Date.now(),
                });
              }

              currentDoc = await vaultAdapter.saveNote(
                diskDoc.filePath,
                remoteMeta.title ?? undefined,
                remoteContent,
                diskDoc.id,
                diskDoc.contentHash,
                boundVaultId
              );
            } else {
              throw err;
            }
          }
        }

        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;

        let updatedMetaRecord: NoteMetadataRecord | null = null;
        if (metaPatch) {
          try {
            updatedMetaRecord = await vaultAdapter.updateNoteMetadata({
              vaultId: boundVaultId,
              filePath: currentDoc.filePath,
              ...metaPatch,
              expectedHash: currentDoc.contentHash,
            });
          } catch (err) {
            if (err instanceof SaveConflictError) {
              const diskDoc = await vaultAdapter.readNote(currentDoc.filePath);
              if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
              if (!conflictCopyCreated) {
                const conflictDoc = await vaultAdapter.createNote({
                  vaultId: boundVaultId,
                  folderPath: folderPath || null,
                  title: `${diskDoc.title} (충돌 사본)`,
                  content: diskDoc.content,
                });
                syncStore.addConflict({
                  noteId: diskDoc.id,
                  filePath: diskDoc.filePath,
                  conflictFilePath: conflictDoc.filePath,
                  diskContent: diskDoc.content,
                  detectedAt: Date.now(),
                });
              }
              updatedMetaRecord = await vaultAdapter.updateNoteMetadata({
                vaultId: boundVaultId,
                filePath: diskDoc.filePath,
                ...metaPatch,
                expectedHash: diskDoc.contentHash,
              });
            } else {
              throw err;
            }
          }
          if (updatedMetaRecord) {
            currentDoc = {
              ...currentDoc,
              title: updatedMetaRecord.title,
              contentHash: updatedMetaRecord.contentHash,
              updatedAt: updatedMetaRecord.updatedAt,
            };
          }
        }

        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;

        if (session && !session.isDisposed) {
          session.setLastExportedHash(currentDoc.contentHash);
        }
        manifestSyncedHashes.set(`${boundVaultId}:${currentDoc.id}`, currentDoc.contentHash);

        const updatedNotes = get().notes.map((n) =>
          n.id === currentDoc.id ? currentDoc : n
        );
        const metadataRecords = updatedMetaRecord
          ? get().metadataRecords.map((m) =>
              m.noteId === updatedMetaRecord!.noteId ? updatedMetaRecord! : m
            )
          : await vaultAdapter.listNoteMetadata(null, updatedNotes);
        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;

        set({
          notes: updatedNotes,
          metadataRecords,
          lastSavedAt: currentDoc.updatedAt,
          conflictMessage: conflictCopyCreated
            ? `외부 수정 충돌이 감지되어 충돌 사본을 보존했습니다: ${currentDoc.filePath}`
            : get().conflictMessage,
        });
      } catch (err) {
        if (err instanceof VaultMismatchError) return;
        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
        set({ conflictMessage: err instanceof Error ? err.message : '원격 노트 저장 실패' });
      }
    }),

  createNote: async (
    title = '제목 없는 노트',
    initialContent?: string,
    folderPath?: string | null,
    localOnly = false
  ) => {
    const boundVaultId = get().vaultId;
    const boundEpoch = vaultSwitchEpoch;
    const cleanTitle = title.trim() || '제목 없는 노트';
    // An explicit null restores a root note, even with a sidebar folder selected.
    const rawFolder = folderPath === undefined ? get().selectedFolder : folderPath;
    // M-09 Fix: If currently selected folder is a read-only shared folder, fall back to root ''
    const effectiveFolder =
      boundVaultId &&
      rawFolder &&
      useFolderSyncStore.getState().getFolderConfig(rawFolder, boundVaultId).syncMode !==
        'local_only' &&
      useFolderSyncStore.getState().getFolderConfig(rawFolder, boundVaultId).role === 'reader'
        ? null
        : rawFolder;

    const saved = await vaultAdapter.createNote({
      vaultId: boundVaultId,
      folderPath: effectiveFolder,
      title: cleanTitle,
      content: initialContent ?? null,
    });

    if (boundVaultId && boundEpoch === vaultSwitchEpoch && get().vaultId === boundVaultId) {
      const noteFolder = deriveFolderPath(saved.filePath);
      if (localOnly || isNoteSyncedReadOnly(boundVaultId, saved)) {
        useFolderSyncStore.getState().setNoteExcluded(saved.id, true, boundVaultId);
        localOnly = true;
      } else if (useFolderSyncStore.getState().isFolderSynced(noteFolder, boundVaultId)) {
        const session = await ensureSyncedNoteSession({
          vaultId: boundVaultId,
          epoch: boundEpoch,
          note: saved,
          getCurrentVaultId: () => get().vaultId,
        });
        if (session && !session.isDisposed) {
          session.bootstrapBrandNewNote(saved.content);
          session.setLastExportedHash(saved.contentHash);
        }
      }
    }

    if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) {
      return saved;
    }

    const nextNotes = [saved, ...get().notes];
    const [metadataRecords, derivedFolders] = await Promise.all([
      vaultAdapter.listNoteMetadata(null, nextNotes),
      vaultAdapter.listFolders(nextNotes),
    ]);
    const folders = boundVaultId
      ? mergeFoldersWithCustom(boundVaultId, derivedFolders)
      : derivedFolders;
    if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) {
      return saved;
    }

    set({
      notes: nextNotes,
      metadataRecords,
      folders,
      activeNoteId: saved.id,
      backlinks: computeBacklinks(saved, nextNotes),
      lastSavedAt: saved.updatedAt,
      conflictMessage: null,
    });

    if (boundVaultId && !localOnly) {
      const noteFolder = deriveFolderPath(saved.filePath);
      const cfg = useFolderSyncStore.getState().getFolderConfig(noteFolder, boundVaultId);
      if (cfg.syncMode !== 'local_only' && cfg.spaceId && cfg.role !== 'reader') {
        const savedMeta = metadataRecords.find((m) => m.noteId === saved.id) ?? null;
        publishLocal(boundVaultId, cfg.spaceId, buildManifestRecord(saved, savedMeta));
        manifestSyncedHashes.set(`${boundVaultId}:${saved.id}`, saved.contentHash);
        void get().syncActiveManifests();
        get().selectNote(saved.id);
      }
    }

    return saved;
  },

  /**
   * M-01, M-09, H-05, H-11:
   * - Serialized per `noteId` via `enqueueNoteMutation` so concurrent title/metadata
   *   and body saves always chain against the freshest `contentHash`.
   * - Rejects direct mutations on read-only shared notes (`M-09`).
   * - Surfaces storage/disk errors in `conflictMessage` AND re-throws so `NoteEditor`
   *   retains `pendingSaveRef` and aborts destructive navigation (`H-05` & `H-11`).
   */
  saveNoteContent: async (noteId: string, content: string, title?: string) =>
    enqueueNoteMutation(noteId, async () => {
      const { notes, vaultId } = get();
      const current = notes.find((n) => n.id === noteId);
      if (!current || !vaultId) return;

      if (isNoteSyncedReadOnly(vaultId, current)) {
        set({ isSaving: false, conflictMessage: READ_ONLY_NOTE_MESSAGE });
        throw new Error(READ_ONLY_NOTE_MESSAGE);
      }

      const boundVaultId = vaultId;
      const boundEpoch = vaultSwitchEpoch;
      const folderPath = deriveFolderPath(current.filePath);
      const syncStore = useFolderSyncStore.getState();
      const cfg = syncStore.getFolderConfig(folderPath, boundVaultId);
      const isSynced =
        cfg.syncMode !== 'local_only' && !syncStore.isNoteExcluded(current.id, boundVaultId);

      set({ isSaving: true });
      try {
        let contentToWrite = content;
        let session: YjsNoteSession | null = null;

        if (isSynced) {
          session = await ensureSyncedNoteSession({
            vaultId: boundVaultId,
            epoch: boundEpoch,
            note: current,
            readOnly: cfg.role === 'reader',
            getCurrentVaultId: () => get().vaultId,
          });
          if (!session || session.isDisposed) {
            throw new Error('동기화 세션이 종료되어 저장을 중단했습니다.');
          }

          const isTrustedManifestHash =
            manifestSyncedHashes.get(`${boundVaultId}:${current.id}`) === current.contentHash;
          const conflict = isTrustedManifestHash
            ? null
            : detectExternalDiskConflict({
                filePath: current.filePath,
                diskHash: current.contentHash,
                lastExportedHash: session.lastExportedHash,
                diskContent: current.content,
              });
          if (conflict) {
            const conflictDoc = await vaultAdapter.createNote({
              vaultId: boundVaultId,
              folderPath: folderPath || null,
              title: `${current.title} (충돌 사본)`,
              content: conflict.diskContent,
            });
            syncStore.addConflict({
              noteId: current.id,
              filePath: current.filePath,
              conflictFilePath: conflictDoc.filePath,
              diskContent: conflict.diskContent,
              detectedAt: Date.now(),
            });
          }
          session.applyLocalContent(content);
          if (title !== undefined) session.applyLocalMetadata({ title });
          if (session.isReadOnly) throw new Error(READ_ONLY_NOTE_MESSAGE);
          contentToWrite = session.getContent();
        }

        const saved = await vaultAdapter.saveNote(
          current.filePath,
          title,
          contentToWrite,
          current.id,
          current.contentHash,
          boundVaultId
        );
        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) {
          return;
        }
        if (session && !session.isDisposed) {
          session.setLastExportedHash(saved.contentHash);
        }
        if (isSynced) {
          manifestSyncedHashes.set(`${boundVaultId}:${saved.id}`, saved.contentHash);
        }

        const updatedNotes = get().notes.map((n) => (n.id === saved.id ? saved : n));
        const metadataRecords = await vaultAdapter.listNoteMetadata(null, updatedNotes);
        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) {
          return;
        }

        const activeNoteNow = updatedNotes.find((n) => n.id === get().activeNoteId) ?? null;
        set({
          notes: updatedNotes,
          metadataRecords,
          isSaving: false,
          lastSavedAt: saved.updatedAt,
          conflictMessage: null,
          backlinks: activeNoteNow
            ? computeBacklinks(activeNoteNow, updatedNotes)
            : get().backlinks,
        });

        if (isSynced && cfg.spaceId && cfg.role !== 'reader') {
          const savedMeta = metadataRecords.find((m) => m.noteId === saved.id) ?? null;
          const manifestSession = spaceManifestManager.getOrCreateSession(cfg.spaceId);
          publishLocal(boundVaultId, cfg.spaceId, buildManifestRecord(saved, savedMeta));
          if (manifestSession.isConnected) {
            offlineDirtyNoteIds.delete(`${boundVaultId}:${saved.id}`);
          } else {
            offlineDirtyNoteIds.add(`${boundVaultId}:${saved.id}`);
          }
        }
      } catch (err) {
        if (err instanceof VaultMismatchError) {
          set({ isSaving: false });
          throw err;
        }
        if (err instanceof SaveConflictError) {
          set({
            isSaving: false,
            conflictMessage: err.message,
          });
          throw err;
        }
        set({
          isSaving: false,
          conflictMessage:
            err instanceof Error
              ? `저장 실패: ${err.message}`
              : '노트를 디스크에 저장하지 못했습니다.',
        });
        throw err;
      }
    }),

  updateActiveContent: async (content: string, title?: string) => {
    const activeId = get().activeNoteId;
    if (!activeId) return;
    await get().saveNoteContent(activeId, content, title);
  },

  updateMetadata: async (noteId, patch, propagateError = false) =>
    enqueueNoteMutation(noteId, async () => {
      const { notes, vaultId } = get();
      const target = notes.find((n) => n.id === noteId);
      if (!target || !vaultId) return;

      if (isNoteSyncedReadOnly(vaultId, target)) {
        set({ conflictMessage: READ_ONLY_NOTE_MESSAGE });
        if (propagateError) throw new Error(READ_ONLY_NOTE_MESSAGE);
        return;
      }

      const boundVaultId = vaultId;
      const boundEpoch = vaultSwitchEpoch;
      const folderPath = deriveFolderPath(target.filePath);
      const syncStore = useFolderSyncStore.getState();
      const cfg = syncStore.getFolderConfig(folderPath, boundVaultId);
      const isSynced =
        cfg.syncMode !== 'local_only' && !syncStore.isNoteExcluded(target.id, boundVaultId);

      try {
        let session: YjsNoteSession | null = null;
        if (isSynced) {
          session = await ensureSyncedNoteSession({
            vaultId: boundVaultId,
            epoch: boundEpoch,
            note: target,
            readOnly: cfg.role === 'reader',
            getCurrentVaultId: () => get().vaultId,
          });
          session?.applyLocalMetadata(patch);
        }

        const updatedRecord = await vaultAdapter.updateNoteMetadata({
          vaultId: boundVaultId,
          filePath: target.filePath,
          ...patch,
          expectedHash: target.contentHash,
        });
        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) {
          return;
        }

        set((state) => ({
          notes: state.notes.map((n) =>
            n.id === updatedRecord.noteId
              ? {
                  ...n,
                  title: updatedRecord.title,
                  contentHash: updatedRecord.contentHash,
                  updatedAt: updatedRecord.updatedAt,
                }
              : n
          ),
          metadataRecords: state.metadataRecords.map((m) =>
            m.noteId === updatedRecord.noteId ? updatedRecord : m
          ),
          lastSavedAt: updatedRecord.updatedAt,
          conflictMessage: null,
        }));

        if (session && !session.isDisposed) {
          session.setLastExportedHash(updatedRecord.contentHash);
        }
        if (isSynced) {
          manifestSyncedHashes.set(
            `${boundVaultId}:${updatedRecord.noteId}`,
            updatedRecord.contentHash
          );
        }

        if (isSynced && cfg.spaceId && cfg.role !== 'reader') {
          const refreshedNote = get().notes.find((n) => n.id === updatedRecord.noteId);
          if (refreshedNote) {
            publishLocal(boundVaultId, cfg.spaceId, buildManifestRecord(refreshedNote, updatedRecord));
          }
        }
      } catch (err) {
        if (err instanceof VaultMismatchError && !propagateError) return;
        set({
          conflictMessage: err instanceof Error ? err.message : '메타데이터 저장 실패',
        });
        if (propagateError) throw err;
      }
    }),

  renameActiveNote: async (newTitle, flushedNoteId) => {
    const initial = get();
    const epoch = vaultSwitchEpoch;
    const initialNote = initial.notes.find(n => n.id === initial.activeNoteId);
    if (!initialNote || !initial.vaultId || (flushedNoteId && flushedNoteId !== initialNote.id)) {
      throw new Error('현재 노트가 변경되었습니다.');
    }

    if (!flushedNoteId && !(await tryFlushEditorBeforeTransition(conflictMessage => set({ conflictMessage })))) {
      throw new Error('편집 내용을 먼저 저장해 주세요.');
    }

    const { notes, activeNoteId, vaultId } = get();
    const current = notes.find(n => n.id === activeNoteId);
    if (!current || current.id !== initialNote.id || !vaultId || initial.vaultId !== vaultId || epoch !== vaultSwitchEpoch) {
      throw new Error('현재 노트가 변경되었습니다.');
    }
    if (isNoteSyncedReadOnly(vaultId, current)) throw new Error(READ_ONLY_NOTE_MESSAGE);
    if (current.title === newTitle) return 0;

    const prevHashById = new Map(notes.map(n => [n.id, n.contentHash]));
    const result = await enqueueNoteMutation(current.id, async () => {
      if (epoch !== vaultSwitchEpoch || get().vaultId !== vaultId || get().activeNoteId !== current.id) {
        throw new Error('현재 노트가 변경되었습니다.');
      }
      const latest = get().notes.find(n => n.id === current.id);
      if (!latest || latest.filePath !== current.filePath) throw new Error('현재 파일이 변경되었습니다.');
      const renamed = await vaultAdapter.renameNote(latest.filePath, newTitle, vaultId);
      if (epoch === vaultSwitchEpoch && get().vaultId === vaultId) await get().refreshIndexState();
      return renamed;
    });
    if (epoch !== vaultSwitchEpoch || get().vaultId !== vaultId) return result.updatedBacklinkCount;
    const renamed = get().notes.find(note => note.id === result.note.id);
    const liveSession = syncManager.getSession(vaultId, result.note.id);
    if (renamed && liveSession && !liveSession.isDisposed && !liveSession.isReadOnly) {
      liveSession.applyLocalContent(replaceLeadingTitleHeading(liveSession.getContent(), current.title, renamed.title));
      liveSession.applyLocalMetadata({ title: renamed.title });
      if (liveSession.getContent() === renamed.content) liveSession.setLastExportedHash(renamed.contentHash);
    }
    set({
      activeNoteId: result.note.id,
      lastSavedAt: result.note.updatedAt,
    });

    const latestNotes = get().notes;
    const latestMeta = get().metadataRecords;
    const syncStore = useFolderSyncStore.getState();

    for (const doc of latestNotes) {
      const wasChanged =
        doc.id === result.note.id || prevHashById.get(doc.id) !== doc.contentHash;
      if (!wasChanged) continue;
      const folderPath = deriveFolderPath(doc.filePath);
      const cfg = syncStore.getFolderConfig(folderPath, vaultId);
      if (
        !syncStore.isNoteExcluded(doc.id, vaultId) &&
        cfg.syncMode !== 'local_only' &&
        cfg.spaceId &&
        cfg.role !== 'reader'
      ) {
        const meta = latestMeta.find((m) => m.noteId === doc.id) ?? null;
        publishLocal(vaultId, cfg.spaceId, buildManifestRecord(doc, meta));
        manifestSyncedHashes.set(`${vaultId}:${doc.id}`, doc.contentHash);
      }
    }
    return result.updatedBacklinkCount;
  },

  openOrCreateWikiLink: async (targetText: string) => {
    const { notes, selectNote, createNote } = get();
    const existing = resolveNoteByTarget(notes, targetText);
    if (existing) {
      await selectNote(existing.id);
      return notes.find((n) => n.id === existing.id)!;
    }

    const baseTitle = targetText.includes('|')
      ? targetText.split('|')[0].trim()
      : targetText.trim();
    const cleanTitle = baseTitle.split('/').pop() || baseTitle;
    return createNote(cleanTitle);
  },

  linkMentionInNote: async (sourceNoteId: string, matchedText: string, targetTitle: string) => {
    const { notes, activeNoteId, vaultId } = get();
    const source = notes.find((n) => n.id === sourceNoteId);
    if (!source || !vaultId) return;

    if (isNoteSyncedReadOnly(vaultId, source)) {
      set({ conflictMessage: READ_ONLY_NOTE_MESSAGE });
      return;
    }

    const idx = source.content.normalize('NFC').indexOf(matchedText.normalize('NFC'));
    if (idx === -1) return;

    const updatedContent =
      source.content.slice(0, idx) +
      `[[${targetTitle}]]` +
      source.content.slice(idx + matchedText.length);

    const saved = await vaultAdapter.saveNote(
      source.filePath,
      undefined,
      updatedContent,
      source.id,
      source.contentHash,
      vaultId
    );

    const updatedNotes = get().notes.map((n) => (n.id === saved.id ? saved : n));
    const metadataRecords = await vaultAdapter.listNoteMetadata(null, updatedNotes);
    const active = updatedNotes.find((n) => n.id === activeNoteId) ?? null;

    set({
      notes: updatedNotes,
      metadataRecords,
      lastSavedAt: saved.updatedAt,
      backlinks: active ? computeBacklinks(active, updatedNotes) : get().backlinks,
    });
  },

  applyTemplateToNewNote: async (templateId: string, customTitle?: string) => {
    const { createNote } = get();
    const allTemplates = useTemplateStore.getState().getAllTemplates();
    const template = allTemplates.find((t) => t.id === templateId) ?? allTemplates[0];
    const title =
      customTitle?.trim() ||
      `${template.name} (${new Date().toISOString().slice(0, 10)})`;
    const rendered = renderTemplate(template.content, {
      title,
      author: useFolderSyncStore.getState().userName || '사용자',
    });
    return createNote(title, rendered);
  },

  setQuickOpenVisible: (visible: boolean) => set({ quickOpenVisible: visible }),

  removeCloudCopyForNote: async (noteId: string) => {
    const { vaultId, notes } = get();
    if (!vaultId) return { syncedToServer: false };
    const target = notes.find((n) => n.id === noteId);
    if (!target) return { syncedToServer: false };

    let syncStore = useFolderSyncStore.getState();
    if (!syncStore.authToken && syncStore.userEmail) {
      await syncStore.hydrateAuthToken();
      syncStore = useFolderSyncStore.getState();
    }

    const folderPath = deriveFolderPath(target.filePath);
    const targetSpaceId = resolveTargetSpaceForCloudCleanup(vaultId, folderPath);
    if (!targetSpaceId) return { syncedToServer: false };

    const cfg = syncStore.getFolderConfig(folderPath, vaultId);
    if (cfg.role === 'reader') return { syncedToServer: false };

    const session = spaceManifestManager.getOrCreateSession(targetSpaceId);
    const syncedToServer = await session.ensureConnectedAndSendTombstones({
      serverUrl: syncStore.serverUrl,
      authToken: syncStore.authToken,
      notes: [
        {
          id: target.id,
          filePath: target.filePath,
          folderPath,
          title: target.title,
        },
      ],
    });
    return { syncedToServer };
  },

  removeCloudCopiesForFolder: async (folderPath: string) => {
    const { vaultId, notes } = get();
    if (!vaultId) return { removedCount: 0, syncedToServer: false };

    let syncStore = useFolderSyncStore.getState();
    if (!syncStore.authToken && syncStore.userEmail) {
      await syncStore.hydrateAuthToken();
      syncStore = useFolderSyncStore.getState();
    }

    const norm = normalizeFolderPath(folderPath);
    const affectedNotes = notes.filter((n) => noteInFolderScope(n.filePath, norm));
    if (affectedNotes.length === 0) {
      return { removedCount: 0, syncedToServer: Boolean(syncStore.authToken) };
    }

    const groupedBySpace = new Map<
      string,
      Array<{ id: string; filePath: string; folderPath: string; title: string }>
    >();

    for (const note of affectedNotes) {
      const noteFolder = deriveFolderPath(note.filePath);
      const cfg = syncStore.getFolderConfig(noteFolder, vaultId);
      if (cfg.role === 'reader') continue;
      const targetSpaceId = resolveTargetSpaceForCloudCleanup(vaultId, noteFolder);
      if (!targetSpaceId) continue;
      const list = groupedBySpace.get(targetSpaceId) ?? [];
      list.push({
        id: note.id,
        filePath: note.filePath,
        folderPath: noteFolder,
        title: note.title,
      });
      groupedBySpace.set(targetSpaceId, list);
    }

    if (groupedBySpace.size === 0) {
      return { removedCount: 0, syncedToServer: false };
    }

    let allSynced = true;
    let removedCount = 0;
    for (const [spaceId, batch] of groupedBySpace.entries()) {
      const session = spaceManifestManager.getOrCreateSession(spaceId);
      const sent = await session.ensureConnectedAndSendTombstones({
        serverUrl: syncStore.serverUrl,
        authToken: syncStore.authToken,
        notes: batch,
      });
      if (!sent) allSynced = false;
      else removedCount += batch.length;
    }

    return { removedCount, syncedToServer: allSynced };
  },

  toggleNoteExcluded: async (noteId, excluded, options) => {
    const { vaultId } = get();
    if (!vaultId) return;
    const initialTarget = get().notes.find((n) => n.id === noteId);
    if (!initialTarget) return;

    const ok = await tryFlushEditorBeforeTransition((conflictMessage) =>
      set({ isSaving: false, conflictMessage })
    );
    if (!ok) return;

    const { notes, metadataRecords, activeNoteId } = get();
    const target = notes.find((n) => n.id === noteId);
    if (!target) return;

    const syncStore = useFolderSyncStore.getState();
    const folderPath = deriveFolderPath(target.filePath);
    const cfg = syncStore.getFolderConfig(folderPath, vaultId);

    if (excluded) {
      if (options?.removeCloudCopy) {
        await get().removeCloudCopyForNote(target.id);
      }
      syncManager.disconnectNote(vaultId, target.id);
      manifestSyncedHashes.delete(`${vaultId}:${target.id}`);
      offlineDirtyNoteIds.delete(`${vaultId}:${target.id}`);
      syncStore.setNoteExcluded(target.id, true, vaultId);
      return;
    }

    syncStore.setNoteExcluded(target.id, false, vaultId);
    if (cfg.syncMode !== 'local_only' && cfg.spaceId && cfg.role !== 'reader') {
      const meta = metadataRecords.find((m) => m.noteId === target.id) ?? null;
      spaceManifestManager
        .getOrCreateSession(cfg.spaceId)
        .upsertEntry(buildManifestRecord(target, meta));
      await get().syncActiveManifests();
      if (activeNoteId === target.id) {
        get().selectNote(target.id);
      }
    }
  },

  toggleFolderExcluded: async (folderPath, excluded, options) => {
    const { vaultId } = get();
    if (!vaultId) return;

    const ok = await tryFlushEditorBeforeTransition((conflictMessage) =>
      set({ isSaving: false, conflictMessage })
    );
    if (!ok) return;

    const { notes, activeNoteId } = get();
    const norm = normalizeFolderPath(folderPath);
    const affectedNotes = notes.filter((n) => noteInFolderScope(n.filePath, norm));
    const syncStore = useFolderSyncStore.getState();

    if (excluded) {
      // H-08 Fix: Record exclusion (saving previousSpaceId) first or remove cloud copies via resolved spaceId
      syncStore.setFolderExcluded(norm, true, vaultId);

      for (const note of affectedNotes) {
        syncManager.disconnectNote(vaultId, note.id);
        manifestSyncedHashes.delete(`${vaultId}:${note.id}`);
      }

      if (options?.removeCloudCopies) {
        await get().removeCloudCopiesForFolder(norm);
      }

      await get().syncActiveManifests();
      return;
    }

    syncStore.setFolderExcluded(norm, false, vaultId);
    await get().syncActiveManifests();
    if (activeNoteId) {
      const active = get().notes.find((n) => n.id === activeNoteId);
      if (active && noteInFolderScope(active.filePath, norm)) {
        get().selectNote(activeNoteId);
      }
    }
  },

  setFolderCloudMode: async (folderPath, mode) => {
    const { vaultId } = get();
    if (!vaultId) return;

    const ok = await tryFlushEditorBeforeTransition((conflictMessage) =>
      set({ isSaving: false, conflictMessage })
    );
    if (!ok || get().vaultId !== vaultId) return;

    const syncStore = useFolderSyncStore.getState();
    const { personalSpaceId, defaultSpaceId, authToken } = syncStore;
    const norm = normalizeFolderPath(folderPath);
    if (!authToken || !personalSpaceId) throw new Error('먼저 로그인해 주세요.');
    if (syncStore.isFolderExcludedByAncestor(norm, vaultId) !== null) {
      throw new Error('상위 폴더의 로컬 저장 설정을 먼저 변경해 주세요.');
    }

    const shared = mode === 'cloud_shared';
    const spaceId = shared ? defaultSpaceId : personalSpaceId;
    if (shared && (!spaceId || spaceId === personalSpaceId || spaceId === 'team-space')) {
      throw new Error('계정 메뉴에서 팀 공간에 먼저 연결해 주세요.');
    }

    const { notes, activeNoteId } = get();
    const affectedNotes = notes.filter(note => noteInFolderScope(note.filePath, norm));
    for (const note of affectedNotes) {
      syncManager.disconnectNote(vaultId, note.id);
      manifestSyncedHashes.delete(`${vaultId}:${note.id}`);
    }

    syncStore.setFolderSyncMode(norm, mode, {
      vaultId,
      spaceId,
      role: shared ? 'editor' : 'admin',
    });

    const latestSync = useFolderSyncStore.getState();
    if (latestSync.personalSpaceId) {
      const nextCfg = latestSync.getFolderConfig(norm, vaultId);
      spaceManifestManager.getOrCreateSession(latestSync.personalSpaceId).upsertFolderPolicy({
        folderPath: norm,
        syncMode: mode,
        spaceId: nextCfg.spaceId,
        updatedAt: Date.now(),
      });
    }

    await get().syncActiveManifests();
    if (activeNoteId) {
      const active = get().notes.find((n) => n.id === activeNoteId);
      if (get().vaultId === vaultId && active && noteInFolderScope(active.filePath, norm)) {
        get().selectNote(activeNoteId);
      }
    }
  },

  reconnectSyncNow: async () => {
    const syncStore = useFolderSyncStore.getState();
    if (!syncStore.userEmail) return;
    await syncStore.hydrateAuthToken();
    spaceManifestManager.reconnectAll();
    await get().syncActiveManifests();
    const activeId = get().activeNoteId;
    if (activeId) {
      get().selectNote(activeId);
    }
  },

  handleSyncLogout: async () => {
    const ok = await tryFlushEditorBeforeTransition((conflictMessage) =>
      set({ isSaving: false, conflictMessage })
    );
    if (!ok) return;
    await useFolderSyncStore.getState().logout();
  },

  syncActiveManifests: async () => {
    const boundVaultId = get().vaultId;
    if (!boundVaultId) return;
    const boundEpoch = vaultSwitchEpoch;
    let syncStore = useFolderSyncStore.getState();

    const candidateFolders = new Set<string>(['', ...get().folders]);
    const prefix = `${boundVaultId}::`;
    for (const key of Object.keys(syncStore.folders)) {
      if (key.startsWith(prefix)) {
        candidateFolders.add(key.slice(prefix.length));
      }
    }

    const spaceToFolders = new Map<string, string[]>();
    for (const fp of candidateFolders) {
      const cfg = syncStore.getFolderConfig(fp, boundVaultId);
      if (cfg.syncMode !== 'local_only' && cfg.spaceId) {
        const list = spaceToFolders.get(cfg.spaceId) ?? [];
        list.push(fp);
        spaceToFolders.set(cfg.spaceId, list);
      }
    }

    const activeSpaces = new Set(spaceToFolders.keys());
    spaceManifestManager.disconnectUnusedSpaces(activeSpaces);
    if (activeSpaces.size === 0) return;

    if (!syncStore.authToken && syncStore.userEmail) {
      await syncStore.hydrateAuthToken();
      if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
      syncStore = useFolderSyncStore.getState();
    }
    if (!syncStore.authToken) return;

    for (const [spaceId, folderList] of spaceToFolders.entries()) {
      for (const fp of folderList) {
        void ensureRemoteFolderOnServer({
          serverUrl: syncStore.serverUrl,
          spaceId,
          folderPath: fp || 'root',
          authToken: syncStore.authToken,
        });
      }

      const manifestSession = spaceManifestManager.getOrCreateSession(spaceId);
      if (manifestSession.isInitialSynced) {
        if (spaceId === syncStore.personalSpaceId) {
          const policies = manifestSession.getAllPolicies();
          if (policies.length > 0) {
            useFolderSyncStore.getState().applyRemoteSharedPolicies(boundVaultId, policies);
          }
          const remoteTemplates = manifestSession.getAllTemplates();
          if (remoteTemplates.length > 0) {
            useTemplateStore.getState().reconcileRemoteTemplates(remoteTemplates);
          }
          useTemplateStore.getState().pushAllLocalTemplatesToSpace(spaceId);
        }
        void get().reconcileSpaceManifest({
          vaultId: boundVaultId,
          spaceId,
          entries: manifestSession.getAllEntries(),
          fromCache: true,
          isInitial: true,
          boundEpoch,
        });
      }

      void manifestSession.connect({
        serverUrl: syncStore.serverUrl,
        authToken: syncStore.authToken,
        onStatusChange: (status) => {
          if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
          useFolderSyncStore.getState().setSyncStatus(status);
        },
        onRemotePolicies:
          spaceId === syncStore.personalSpaceId
            ? (policies) => {
                if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
                const changed = useFolderSyncStore
                  .getState()
                  .applyRemoteSharedPolicies(boundVaultId, policies);
                if (changed) {
                  void get().syncActiveManifests();
                }
              }
            : undefined,
        onRemoteTemplates:
          spaceId === syncStore.personalSpaceId
            ? (remoteTemplates) => {
                if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
                if (useFolderSyncStore.getState().personalSpaceId !== spaceId) return;
                useTemplateStore.getState().reconcileRemoteTemplates(remoteTemplates);
                useTemplateStore.getState().pushAllLocalTemplatesToSpace(spaceId);
              }
            : undefined,
        onRemoteManifest: (entries, isInitial, changedIds) => {
          if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
          void get().reconcileSpaceManifest({
            vaultId: boundVaultId,
            spaceId,
            entries,
            isInitial,
            changedIds,
            boundEpoch,
          });
        },
      });
    }
  },

  reconcileSpaceManifest: async ({
    vaultId: boundVaultId,
    spaceId,
    entries,
    isInitial,
    changedIds,
    fromCache = false,
    boundEpoch = vaultSwitchEpoch,
  }) => {
    const run = async () => {
      if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
      const syncStore = useFolderSyncStore.getState();
      const isFolderMappedToSpace = (folderPath: string): boolean => {
        const cfg = syncStore.getFolderConfig(folderPath, boundVaultId);
        return cfg.syncMode !== 'local_only' && cfg.spaceId === spaceId;
      };

      const allMappedRemote = entries.filter((e) => isFolderMappedToSpace(e.folderPath));
      // M-12 Fix: On incremental updates (`!isInitial && changedIds`), reconcile ONLY mutated keys in O(K)!
      const entriesToProcess =
        !isInitial && changedIds && changedIds.size > 0
          ? allMappedRemote.filter((e) => changedIds.has(e.id))
          : allMappedRemote;

      let workingNotes = [...get().notes];
      const byId = new Map<string, NoteDocument>();
      const byPath = new Map<string, NoteDocument>();
      for (const n of workingNotes) {
        byId.set(n.id, n);
        byPath.set(n.filePath, n);
      }
      const metaById = new Map<string, NoteMetadataRecord>(
        get().metadataRecords.map((m) => [m.noteId, m])
      );

      let changed = false;
      let receivedAttachmentHashes = false;

      const upsertWorkingNote = (nextDoc: NoteDocument, replacedDoc?: NoteDocument) => {
        if (replacedDoc) {
          byId.delete(replacedDoc.id);
          byPath.delete(replacedDoc.filePath);
        }
        const existingIdx = workingNotes.findIndex(
          (n) => n.id === nextDoc.id || (replacedDoc && n.id === replacedDoc.id)
        );
        if (existingIdx >= 0) {
          workingNotes[existingIdx] = nextDoc;
        } else {
          workingNotes = [nextDoc, ...workingNotes];
        }
        byId.set(nextDoc.id, nextDoc);
        byPath.set(nextDoc.filePath, nextDoc);
      };

      // 1. Apply remote deletions, creations, renames, and updates
      for (const entry of entriesToProcess) {
        if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
        if (syncStore.isNoteExcluded(entry.id, boundVaultId)) {
          continue;
        }
        const local = byId.get(entry.id);
        const pending = pendingChange(boundVaultId, spaceId, entry.id);
        const writable = syncStore.getFolderConfig(entry.folderPath, boundVaultId).role !== 'reader';
        // Never let a previous space delete or overwrite the note at its new location.
        const movedAway = local && !isFolderMappedToSpace(deriveFolderPath(local.filePath));
        if (pending?.kind === 'delete' && (!local || movedAway)) {
          if (entry.deletedAt !== null) {
            if (!fromCache) recordChange(boundVaultId, spaceId, entry.id);
          } else if (writable && entry.updatedAt <= pending.at) {
            spaceManifestManager.getOrCreateSession(spaceId).markDeleted(entry);
          } else {
            set({ conflictMessage: '원격 변경 또는 권한 변경으로 삭제 동기화를 보류했습니다.' });
          }
          continue;
        }
        if (movedAway || pending?.kind === 'delete') continue;
        if (local && pending?.kind === 'edit') {
          // A cached snapshot may carry a later timestamp from a prior session.
          // Only a live manifest can resolve conflicts with unsent edits.
          if (fromCache && Math.max(entry.updatedAt, entry.deletedAt ?? 0) > local.updatedAt) continue;
          offlineDirtyNoteIds.add(`${boundVaultId}:${local.id}`);
        }
        // An old tombstone must never delete a different note reusing the path.
        if (!local && byPath.has(entry.filePath)) {
          if (entry.deletedAt === null) set({ conflictMessage: `동일 경로에 다른 노트가 있습니다: ${entry.filePath}` });
          continue;
        }

        if (entry.deletedAt !== null) {
          if (local) {
            const noteKey = `${boundVaultId}:${local.id}`;
            const lastSyncedHash = manifestSyncedHashes.get(noteKey);
            const localModifiedOffline =
              offlineDirtyNoteIds.has(noteKey) ||
              (lastSyncedHash !== undefined && lastSyncedHash !== local.contentHash);
            if (localModifiedOffline && local.updatedAt >= entry.deletedAt) {
              const cfg = syncStore.getFolderConfig(entry.folderPath, boundVaultId);
              const session = spaceManifestManager.getSession(spaceId);
              if (session && cfg.role !== 'reader') {
                const meta = metaById.get(local.id) ?? null;
                session.upsertEntry(buildManifestRecord(local, meta));
                manifestSyncedHashes.set(noteKey, local.contentHash);
                if (session.isConnected) offlineDirtyNoteIds.delete(noteKey);
              }
              continue;
            }

            if (get().activeNoteId === local.id) {
              if (!(await tryFlushEditorBeforeTransition(conflictMessage => set({ conflictMessage })))) continue;
              if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
              const latest = get().notes.find(note => note.id === local.id);
              if (latest?.contentHash !== local.contentHash) {
                if (latest) upsertWorkingNote(latest, local);
                set({ conflictMessage: '편집 중인 노트의 원격 삭제를 보류했습니다.' });
                continue;
              }
            }
            const trashStore = useTrashAndHistoryStore.getState();
            const alreadyTrashed = trashStore
              .getVaultTrash(boundVaultId)
              .some((t) => t.originalNoteId === local.id);
            if (!alreadyTrashed) {
              trashStore.moveToTrash(boundVaultId, local, false, metaById.get(local.id));
            }
            syncManager.disconnectNote(boundVaultId, local.id);
            manifestSyncedHashes.delete(noteKey);
            offlineDirtyNoteIds.delete(noteKey);
            await vaultAdapter.deleteNote(local.filePath, boundVaultId);
            byId.delete(local.id);
            byPath.delete(local.filePath);
            workingNotes = workingNotes.filter((n) => n.id !== local.id);
            changed = true;
          }
          continue;
        }

        if (entry.attachmentHashes) {
          rememberAttachmentHashes(boundVaultId, entry.id, entry.attachmentHashes, spaceId);
          receivedAttachmentHashes = true;
        }
        const localMeta = local ? metaById.get(local.id) : undefined;
        const metaDiffers =
          !localMeta ||
          localMeta.status !== entry.status ||
          (localMeta.dueDate ?? null) !== (entry.dueDate ?? null) ||
          (localMeta.assignee ?? null) !== (entry.assignee ?? null) ||
          JSON.stringify(localMeta.tags) !== JSON.stringify(entry.tags);

        const docDiffers =
          !local ||
          local.id !== entry.id ||
          local.filePath !== entry.filePath ||
          local.title !== entry.title ||
          local.content !== entry.content ||
          metaDiffers;

        if (!docDiffers) {
          if (!fromCache && pending?.kind === 'edit' && local && local.content === entry.content) {
            recordChange(boundVaultId, spaceId, entry.id);
            offlineDirtyNoteIds.delete(boundVaultId + ':' + entry.id);
          }
          if (local) {
            manifestSyncedHashes.set(`${boundVaultId}:${local.id}`, local.contentHash);
            if (local.updatedAt !== entry.updatedAt) {
              const syncedTimestampDoc = await vaultAdapter.upsertSyncedNote(
                {
                  id: local.id,
                  filePath: local.filePath,
                  title: local.title,
                  content: local.content,
                  status: localMeta?.status ?? entry.status,
                  dueDate: localMeta?.dueDate ?? entry.dueDate,
                  assignee: localMeta?.assignee ?? entry.assignee,
                  tags: localMeta?.tags ?? entry.tags,
                  updatedAt: entry.updatedAt,
                  expectedHash: local.contentHash,
                },
                boundVaultId
              );
              manifestSyncedHashes.set(
                `${boundVaultId}:${syncedTimestampDoc.id}`,
                syncedTimestampDoc.contentHash
              );
              upsertWorkingNote(syncedTimestampDoc, local);
              changed = true;
            }
          }
          continue;
        }

        if (local && local.id === get().activeNoteId && get().isSaving) {
          continue;
        }

        if (local) {
          const noteKey = `${boundVaultId}:${local.id}`;
          const lastSyncedHash = manifestSyncedHashes.get(noteKey);
          const localModifiedOffline =
            offlineDirtyNoteIds.has(noteKey) ||
            (lastSyncedHash !== undefined && lastSyncedHash !== local.contentHash);
          if (localModifiedOffline) {
            if (local.updatedAt >= entry.updatedAt) {
              const cfg = syncStore.getFolderConfig(entry.folderPath, boundVaultId);
              const session = spaceManifestManager.getSession(spaceId);
              if (session && cfg.role !== 'reader') {
                session.upsertEntry(buildManifestRecord(local, localMeta ?? null));
                manifestSyncedHashes.set(noteKey, local.contentHash);
                if (session.isConnected) offlineDirtyNoteIds.delete(noteKey);
              }
              continue;
            }
            if (local.content !== entry.content) {
              const conflictDoc = await vaultAdapter.createNote({
                vaultId: boundVaultId,
                folderPath: entry.folderPath || null,
                title: `${local.title} (충돌 사본)`,
                content: local.content,
              });
              syncStore.addConflict({
                noteId: local.id,
                filePath: local.filePath,
                conflictFilePath: conflictDoc.filePath,
                diskContent: local.content,
                detectedAt: Date.now(),
              });
              upsertWorkingNote(conflictDoc);
              changed = true;
            }
            offlineDirtyNoteIds.delete(noteKey);
          }
        }

        // H-06 & H-07 Fix: Atomic single-write remote upsert with `expectedHash` validation
        // so external disk edits occurring concurrently are preserved as a conflict copy!
        let upserted: NoteDocument;
        try {
          upserted = await vaultAdapter.upsertSyncedNote(
            {
              id: entry.id,
              filePath: entry.filePath,
              title: entry.title,
              content: entry.content,
              status: entry.status,
              dueDate: entry.dueDate,
              assignee: entry.assignee,
              tags: entry.tags,
              updatedAt: entry.updatedAt,
              expectedHash: local?.id === entry.id ? local.contentHash : null,
            },
            boundVaultId
          );
        } catch (err) {
          if (err instanceof SaveConflictError && local) {
            const diskDoc = await vaultAdapter.readNote(local.filePath);
            if (diskDoc.content.trim() !== entry.content.trim()) {
              const conflictDoc = await vaultAdapter.createNote({
                vaultId: boundVaultId,
                folderPath: entry.folderPath || null,
                title: `${diskDoc.title} (충돌 사본)`,
                content: diskDoc.content,
              });
              syncStore.addConflict({
                noteId: diskDoc.id,
                filePath: diskDoc.filePath,
                conflictFilePath: conflictDoc.filePath,
                diskContent: diskDoc.content,
                detectedAt: Date.now(),
              });
              upsertWorkingNote(conflictDoc);
            }
            upserted = await vaultAdapter.upsertSyncedNote(
              {
                id: entry.id,
                filePath: entry.filePath,
                title: entry.title,
                content: entry.content,
                status: entry.status,
                dueDate: entry.dueDate,
                assignee: entry.assignee,
                tags: entry.tags,
                updatedAt: entry.updatedAt,
                expectedHash: diskDoc.contentHash,
              },
              boundVaultId
            );
          } else {
            throw err;
          }
        }

        if (pending?.kind === 'edit') recordChange(boundVaultId, spaceId, entry.id);
        manifestSyncedHashes.set(boundVaultId + ':' + upserted.id, upserted.contentHash);

        const activeSession = syncManager.getSession(boundVaultId, upserted.id);
        if (activeSession && !activeSession.isDisposed) {
          activeSession.setLastExportedHash(upserted.contentHash);
        }

        upsertWorkingNote(upserted, local);
        changed = true;
      }

      // 2. On initial sync (or newly enabled folder), publish any local notes in mapped folders
      //    that do NOT exist in the remote manifest yet (neither active nor tombstoned).
      if (isInitial) {
        const session = spaceManifestManager.getSession(spaceId);
        if (session) {
          const remoteKnownIds = new Set(allMappedRemote.map((r) => r.id));
          const remoteKnownPaths = new Set(allMappedRemote.map((r) => r.filePath));
          for (const localNote of workingNotes) {
            if (syncStore.isNoteExcluded(localNote.id, boundVaultId)) continue;
            const fp = deriveFolderPath(localNote.filePath);
            if (!isFolderMappedToSpace(fp)) continue;
            const cfg = syncStore.getFolderConfig(fp, boundVaultId);
            if (cfg.role === 'reader') continue;
            if (!remoteKnownIds.has(localNote.id) && !remoteKnownPaths.has(localNote.filePath)) {
              const meta = metaById.get(localNote.id) ?? null;
              session.upsertEntry(buildManifestRecord(localNote, meta));
              manifestSyncedHashes.set(
                `${boundVaultId}:${localNote.id}`,
                localNote.contentHash
              );
            }
          }
        }
      }

      if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
      if (!changed) {
        // A hash-only manifest update does not trigger React's note subscription.
        if (receivedAttachmentHashes) scheduleNoteAttachments(boundVaultId, get().notes);
        return;
      }

      const [metadataRecords, derivedFolders] = await Promise.all([
        vaultAdapter.listNoteMetadata(null, workingNotes),
        vaultAdapter.listFolders(workingNotes),
      ]);
      const folders = mergeFoldersWithCustom(boundVaultId, derivedFolders);
      if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;

      const prevActiveId = get().activeNoteId;
      const nextActive =
        (prevActiveId ? workingNotes.find((n) => n.id === prevActiveId) : null) ??
        workingNotes[0] ??
        null;
      const currentSelectedFolder = get().selectedFolder;
      const nextSelectedFolder =
        currentSelectedFolder && !folders.includes(currentSelectedFolder)
          ? null
          : currentSelectedFolder;

      set({
        notes: workingNotes,
        metadataRecords,
        folders,
        selectedFolder: nextSelectedFolder,
        activeNoteId: nextActive?.id ?? null,
        backlinks: nextActive ? computeBacklinks(nextActive, workingNotes) : [],
      });

      if (nextActive && nextActive.id !== prevActiveId) {
        get().selectNote(nextActive.id);
      }
    };

    manifestReconcileChain = manifestReconcileChain.then(run, run);
    try {
      await manifestReconcileChain;
    } catch (err) {
      if (boundEpoch !== vaultSwitchEpoch || get().vaultId !== boundVaultId) return;
      set({ conflictMessage: err instanceof Error ? err.message : '동기화 변경 사항 저장 실패' });
    }
  },
}));


// Read current permissions and content again when an asynchronous upload finishes.
export function scheduleNoteAttachments(vaultId: string, notes: NoteDocument[]) {
  const auth = useFolderSyncStore.getState();
  if (!auth.authToken) return;
  scheduleAttachmentSync(vaultId, notes, uploaded => {
    const state = useNoteStore.getState();
    const sync = useFolderSyncStore.getState();
    if (state.vaultId !== vaultId || auth.authToken !== sync.authToken) return;
    const note = state.notes.find(n => n.id === uploaded.id);
    if (!note || note.filePath !== uploaded.filePath || sync.isNoteExcluded(note.id, vaultId)) return;
    const cfg = sync.getFolderConfig(deriveFolderPath(note.filePath), vaultId);
    if (!cfg.spaceId || cfg.syncMode === 'local_only' || cfg.role === 'reader') return;
    const meta = state.metadataRecords.find(m => m.noteId === note.id);
    spaceManifestManager.getOrCreateSession(cfg.spaceId).upsertEntry(buildManifestRecord(note, meta));
  });
}

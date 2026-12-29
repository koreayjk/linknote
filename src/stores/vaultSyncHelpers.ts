import { getAttachmentHashes } from '../features/sync/attachmentQueue';
import {
  deriveFolderPath,
  type NoteMetadataRecord,
} from '../features/database/frontmatterProps';
import {
  folderSyncStorageKey,
  normalizeFolderPath,
  useFolderSyncStore,
} from '../features/sync/folderSyncStore';
import type { ManifestNoteRecord } from '../features/sync/spaceManifest';
import type { YjsMetadataPatch } from '../features/sync/yjsBridge';
import type { NoteDocument, UpdateNoteMetadataPayload } from '../types';

const CUSTOM_FOLDERS_PREFIX = 'linknote_custom_folders_v1:';
const memoryCustomFolders = new Map<string, string[]>();

export function loadCustomFolders(vaultId: string): string[] {
  if (typeof localStorage === 'undefined') {
    return memoryCustomFolders.get(vaultId) ?? [];
  }
  try {
    const raw = localStorage.getItem(`${CUSTOM_FOLDERS_PREFIX}${vaultId}`);
    if (!raw) return memoryCustomFolders.get(vaultId) ?? [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return memoryCustomFolders.get(vaultId) ?? [];
  }
}

export function saveCustomFolders(vaultId: string, folders: string[], requirePersistence = false): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(`${CUSTOM_FOLDERS_PREFIX}${vaultId}`, JSON.stringify(folders));
    } catch {
      if (requirePersistence) throw new Error('폴더 목록을 저장하지 못했습니다.');
    }
  }
  memoryCustomFolders.set(vaultId, folders);
}

export function mergeFoldersWithCustom(vaultId: string, derivedFolders: string[]): string[] {
  const custom = loadCustomFolders(vaultId);
  const merged = new Set<string>();
  for (const fp of [...derivedFolders, ...custom]) {
    const clean = normalizeFolderPath(fp);
    if (clean) merged.add(clean);
  }
  return Array.from(merged).sort((a, b) => a.localeCompare(b, 'ko'));
}

export function expandFolderPaths(folders: string[]): string[] {
  const paths = new Set<string>();
  for (const folder of folders) {
    const parts = folder.split('/').filter(Boolean);
    for (let index = 1; index <= parts.length; index++) {
      paths.add(parts.slice(0, index).join('/'));
    }
  }
  return [...paths];
}

export function noteInFolderScope(noteFilePath: string, targetFolderPath: string): boolean {
  return folderInScope(deriveFolderPath(noteFilePath), targetFolderPath);
}

export function folderInScope(folderPath: string, targetFolderPath: string): boolean {
  const folder = normalizeFolderPath(folderPath);
  const target = normalizeFolderPath(targetFolderPath);
  if (!target) {
    // Root ('') only matches root-level notes, never named subfolders.
    return folder === '';
  }
  return folder === target || folder.startsWith(`${target}/`);
}

export function applySecondaryVaultSyncGuard(vaultId: string, rootPath: string): void {
  const syncStore = useFolderSyncStore.getState();
  if (!syncStore.userEmail || !syncStore.personalSpaceId) return;

  if (
    syncStore.primarySyncedVaultId &&
    syncStore.primarySyncedVaultId !== vaultId &&
    syncStore.vaultAutoSync[vaultId] === undefined
  ) {
    // Pause auto-sync on a newly opened secondary vault until the user explicitly chooses
    syncStore.setVaultAutoSync(vaultId, false);
    syncStore.setPendingVaultSyncPrompt({ vaultId, vaultPath: rootPath });
  } else if (!syncStore.primarySyncedVaultId && syncStore.vaultAutoSync[vaultId] !== false) {
    syncStore.setVaultAutoSync(vaultId, true);
  }
}

export function buildManifestRecord(
  note: NoteDocument,
  meta?: NoteMetadataRecord | null
): ManifestNoteRecord {
  const folderPath = deriveFolderPath(note.filePath);
  const vaultId = useFolderSyncStore.getState().activeVaultId;
  return {
    id: note.id,
    attachmentHashes: vaultId ? getAttachmentHashes(vaultId, note) : undefined,
    filePath: note.filePath,
    folderPath,
    title: note.title,
    content: note.content,
    status: meta?.status ?? '대기',
    dueDate: meta?.dueDate ?? null,
    assignee: meta?.assignee ?? null,
    tags: meta?.tags ? [...meta.tags] : [],
    deletedAt: null,
    updatedAt: note.updatedAt,
  };
}

function tagsEqual(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

export function buildRemoteMetadataDiff(
  remoteMeta: YjsMetadataPatch,
  currentMeta: NoteMetadataRecord | undefined
): Omit<UpdateNoteMetadataPayload, 'filePath' | 'expectedHash' | 'vaultId'> | null {
  const patch: Omit<UpdateNoteMetadataPayload, 'filePath' | 'expectedHash' | 'vaultId'> = {};
  let hasDiff = false;

  if (remoteMeta.title !== undefined && remoteMeta.title !== currentMeta?.title) {
    patch.title = remoteMeta.title;
    hasDiff = true;
  }
  if (remoteMeta.status !== undefined && remoteMeta.status !== currentMeta?.status) {
    patch.status = remoteMeta.status;
    hasDiff = true;
  }
  if (remoteMeta.dueDate !== undefined && remoteMeta.dueDate !== (currentMeta?.dueDate ?? null)) {
    patch.dueDate = remoteMeta.dueDate;
    hasDiff = true;
  }
  if (remoteMeta.assignee !== undefined && remoteMeta.assignee !== (currentMeta?.assignee ?? null)) {
    patch.assignee = remoteMeta.assignee;
    hasDiff = true;
  }
  if (remoteMeta.tags !== undefined && !tagsEqual(remoteMeta.tags, currentMeta?.tags)) {
    patch.tags = remoteMeta.tags;
    hasDiff = true;
  }

  return hasDiff ? patch : null;
}

/**
 * H-08: Resolves the remote `spaceId` that a folder (or excluded folder) was synced to
 * prior to exclusion so deferred "클라우드 사본 제거" targets the exact remote space.
 */
export function resolveTargetSpaceForCloudCleanup(
  vaultId: string,
  folderPath: string
): string | null {
  const syncStore = useFolderSyncStore.getState();
  const norm = normalizeFolderPath(folderPath);
  const cfg = syncStore.getFolderConfig(norm, vaultId);
  if (cfg.spaceId) return cfg.spaceId;

  const directEntry = syncStore.folders[folderSyncStorageKey(vaultId, norm)];
  if (directEntry?.previousSpaceId) return directEntry.previousSpaceId;

  if (norm) {
    const parts = norm.split('/').filter(Boolean);
    for (let i = parts.length - 1; i >= 1; i -= 1) {
      const ancestor = parts.slice(0, i).join('/');
      const ancestorEntry = syncStore.folders[folderSyncStorageKey(vaultId, ancestor)];
      if (ancestorEntry?.previousSpaceId) return ancestorEntry.previousSpaceId;
      if (ancestorEntry?.spaceId) return ancestorEntry.spaceId;
    }
  }

  return syncStore.personalSpaceId ?? null;
}

import { useFolderSyncStore } from '../features/sync/folderSyncStore';
import { spaceManifestManager, type ManifestNoteRecord } from '../features/sync/spaceManifest';

// Only identity and intent are retained. The Vault is authoritative for the body.
// A session's in-memory Y.Doc is not proof that a write reached the server.
type Change = { kind: 'edit' | 'delete'; at: number };
const volatile = new Map<string, Change>();

function key(vault: string, space: string, id: string) {
  const { serverUrl, userEmail } = useFolderSyncStore.getState();
  return 'linknote_pending_v1:' + JSON.stringify([serverUrl, userEmail, vault, space, id]);
}

export function pendingChange(vault: string, space: string, id: string): Change | undefined {
  const k = key(vault, space, id);
  if (typeof localStorage === 'undefined') return volatile.get(k);
  const raw = localStorage.getItem(k);
  if (!raw) return;
  const change = JSON.parse(raw);
  if (!['edit', 'delete'].includes(change?.kind) || !Number.isFinite(change.at)) {
    throw new Error('동기화 대기 기록을 읽을 수 없습니다.');
  }
  return change;
}

export function recordChange(vault: string, space: string, id: string, change?: Change) {
  writeChange(key(vault, space, id), change);
}

function writeChange(k: string, change?: Change) {
  if (typeof localStorage === 'undefined') {
    if (change) volatile.set(k, change);
    else volatile.delete(k);
  } else if (change) {
    localStorage.setItem(k, JSON.stringify(change));
  } else {
    localStorage.removeItem(k);
  }
}

// Stage the intent before deleting a source file. Rollback uses the captured
// account scope even if a user changes accounts during filesystem I/O.
export function stageDeletion(vault: string, space: string, id: string) {
  const k = key(vault, space, id);
  const previous = pendingChange(vault, space, id);
  recordChange(vault, space, id, { kind: 'delete', at: Date.now() });
  return () => writeChange(k, previous);
}

export function publishLocal(vault: string, space: string, entry: ManifestNoteRecord) {
  const session = spaceManifestManager.getOrCreateSession(space);
  if (!session.isConnected || !session.isInitialSynced || pendingChange(vault, space, entry.id)) {
    recordChange(vault, space, entry.id, { kind: 'edit', at: entry.updatedAt });
  }
  session.upsertEntry(entry);
}

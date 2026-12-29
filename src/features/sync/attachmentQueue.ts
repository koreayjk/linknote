import { attachmentDigest, assetBasename } from '../../lib/attachmentStorage';
import { vaultAdapter } from '../../lib/vaultAdapter';
import type { NoteDocument } from '../../types';
import { deriveFolderPath } from '../database/frontmatterProps';
import { downloadAttachment, extractReferencedAssets, uploadAttachmentIfNeeded } from './attachmentSync';
import { registerLogoutCleanup, useFolderSyncStore } from './folderSyncStore';
import { ensureRemoteFolderOnServer } from './spaceManifest';

type Hashes = Record<string, string>;
const known = new Map<string, { hashes: Hashes; spaceId?: string }>();
const completed = new Set<string>();
const state = useFolderSyncStore.getState;
let serial = Promise.resolve();
let revision = 0;

registerLogoutCleanup(() => {
  revision++;
  known.clear();
  completed.clear();
});

function noteKey(vaultId: string, noteId: string) {
  return JSON.stringify([state().serverUrl, state().userEmail, vaultId, noteId]);
}

export function rememberAttachmentHashes(vaultId: string, noteId: string, hashes?: Hashes, spaceId?: string) {
  if (!hashes || typeof hashes !== 'object') return;
  const valid = Object.entries(hashes).filter(([key, value]) =>
    /^assets\/[^/\\]+$/.test(key) && typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
  known.set(noteKey(vaultId, noteId), { hashes: Object.fromEntries(valid), spaceId });
}

export function getAttachmentHashes(vaultId: string, note: NoteDocument): Hashes | undefined {
  const record = known.get(noteKey(vaultId, note.id));
  if (!record) return;
  const { hashes, spaceId } = record;
  if (spaceId && state().getFolderConfig(deriveFolderPath(note.filePath), vaultId).spaceId !== spaceId) return;
  const refs = extractReferencedAssets(note.content);
  const result = Object.fromEntries(refs.filter(ref => hashes[ref]).map(ref => [ref, hashes[ref]]));
  return Object.keys(result).length ? result : undefined;
}

// The manifest and the local attachment index are the durable work list. Re-scan
// on login, note updates and reconnect, without retaining credentials in storage.
export function scheduleAttachmentSync(
  vaultId: string,
  notes: NoteDocument[],
  onUploaded: (note: NoteDocument) => void,
): Promise<void> {
  const { authToken: token, serverUrl } = state();
  const sequence = ++revision;
  const current = () => sequence === revision && state().authToken === token &&
    state().serverUrl === serverUrl && state().activeVaultId === vaultId;
  if (!token.trim() || !current()) return Promise.resolve();

  const run = async () => {
    if (!current()) return;
    const assets = new Map((await vaultAdapter.listAttachments()).map(a => [a.relPath, a]));
    for (const note of notes) {
      if (!current()) return;
      const folder = deriveFolderPath(note.filePath);
      const cfg = state().getFolderConfig(folder, vaultId);
      const spaceId = cfg.spaceId;
      const allowed = () => current() && !state().isNoteExcluded(note.id, vaultId) &&
        state().getFolderConfig(folder, vaultId).spaceId === spaceId;
      if (!spaceId || cfg.syncMode === 'local_only' || !allowed()) continue;
      const hashes = getAttachmentHashes(vaultId, note) ?? {};
      let publish = false;
      for (const link of extractReferencedAssets(note.content)) {
        if (!allowed()) break;
        const path = folder ? folder + '/' + link : link;
        const remote = hashes[link];
        const local = assets.get(path);
        const params = { serverUrl, spaceId, token };
        try {
          assetBasename(path);
          if (remote && !local) {
            const bytes = await downloadAttachment({ ...params, sha256: remote });
            if (await attachmentDigest(bytes) !== remote) throw new Error('첨부파일 해시 불일치');
            if (!allowed()) break;
            const record = await vaultAdapter.restoreAttachment(note.filePath, path, bytes, vaultId);
            assets.set(path, record);
            if (typeof window !== 'undefined') window.dispatchEvent(new Event('linknote-attachment'));
          } else if (local && !remote && cfg.role !== 'reader') {
            const { sha256, mimeType } = local;
            const key = JSON.stringify([serverUrl, spaceId, sha256]);
            if (!completed.has(key)) {
              const bytes = await vaultAdapter.readAttachmentBytes(path, vaultId);
              if (await attachmentDigest(bytes) !== sha256) throw new Error('첨부파일 해시 불일치');
              if (!allowed()) break;
              const folderId = cfg.folderId ?? (folder || 'root');
              await ensureRemoteFolderOnServer({ serverUrl, spaceId, folderPath: folderId, authToken: token });
              if (!allowed() || state().getFolderConfig(folder, vaultId).role === 'reader') break;
              const result = await uploadAttachmentIfNeeded({ ...params, folderId, sha256, mimeType, bytes });
              if (result.sha256 !== sha256) throw new Error('업로드 해시 불일치');
              if (!allowed()) break;
              completed.add(key);
            }
            hashes[link] = sha256;
            publish = true;
          } else if (remote && local && local.sha256 !== remote) {
            throw new Error('동일 경로의 로컬 첨부파일과 서버 사본이 다릅니다.');
          }
        } catch (error) {
          if (current()) {
            state().setSyncStatus('offline');
            console.warn('첨부파일 동기화 보류', error);
          }
        }
      }
      if (publish && allowed()) {
        rememberAttachmentHashes(vaultId, note.id, hashes, spaceId);
        onUploaded(note);
      }
    }
  };
  serial = serial.then(run).catch(error => {
    if (current()) {
      state().setSyncStatus('offline');
      console.warn('첨부파일 색인 확인 실패', error);
    }
  });
  return serial;
}

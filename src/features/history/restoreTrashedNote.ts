import { applyFrontmatterProps } from '../database/frontmatterProps';
import { useFolderSyncStore } from '../sync/folderSyncStore';
import { flushPendingEditorSave, useNoteStore } from '../../stores/noteStore';
import type { TrashedNote } from './trashAndHistoryStore';

export async function restoreTrashedNote(item: TrashedNote, vaultId: string | null) {
  await flushPendingEditorSave();
  if (!vaultId || item.vaultId !== vaultId || useNoteStore.getState().vaultId !== vaultId) {
    throw new Error('복원 대상 Vault가 변경되었습니다.');
  }
  const cfg = useFolderSyncStore.getState().getFolderConfig(item.folderPath, vaultId);
  if (cfg.syncMode !== 'local_only' && cfg.role === 'reader') {
    throw new Error('원래 폴더가 읽기 전용입니다.');
  }
  const localOnly = item.localOnly ||
    useFolderSyncStore.getState().isNoteExcluded(item.originalNoteId, vaultId);
  const content = item.properties
    ? applyFrontmatterProps(item.content, item.properties) : item.content;
  return useNoteStore.getState().createNote(item.title, content, item.folderPath || null, localOnly);
}

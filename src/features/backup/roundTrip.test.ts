import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { vaultAdapter } from '../../lib/vaultAdapter';
import { useNoteStore } from '../../stores/noteStore';
import {
  buildVaultBackupBundle,
  parseBackupBundleJson,
  restoreVaultBackup,
} from './googleDriveBackup';

it('round-trips root and nested notes with binary attachments across browser vaults', async () => {
  const store = useNoteStore.getState();
  await store.initVault('backup-from');
  const from = useNoteStore.getState().vaultId!;
  const data = Uint8Array.of(0, 255, 0, 128, 0, 1);
  const asset = await vaultAdapter.saveAttachment('자료/예시.md', '그림.png', data, from);
  const content = '![그림](' + encodeURI(asset.markdownLink) + ')';
  await store.createNote('예시', content, '자료');
  await store.createNote('루트', '본문', null);
  const bundle = parseBackupBundleJson(
    JSON.stringify(
      await buildVaultBackupBundle('backup-from', useNoteStore.getState().notes, true, from),
    ),
  );
  await store.initVault('backup-to');
  store.setSelectedFolder('다른 폴더');
  const to = useNoteStore.getState().vaultId!;
  const restore = () => restoreVaultBackup(bundle, useNoteStore.getState(), store.createNote, to);
  expect(await restore()).toBe(2);
  expect(await restore()).toBe(0);
  expect(
    useNoteStore
      .getState()
      .notes.map((n) => n.filePath)
      .sort(),
  ).toEqual(['루트.md', '자료/예시.md']);
  expect(await vaultAdapter.readAttachmentBytes(asset.relPath, to)).toEqual(data);
});

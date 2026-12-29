import { expect, it } from 'vitest';
import { useNoteStore } from './noteStore';
import { SpaceManifestSession } from '../features/sync/spaceManifest';
import { buildManifestRecord } from './vaultSyncHelpers';

it('M03 restores an explicit root independently from the selected folder', async () => {
  const store = useNoteStore.getState();
  await store.initVault('neon-root');
  store.setSelectedFolder('Inbox');
  expect((await store.createNote('root', '', null)).filePath).toBe('root.md');
  expect((await store.createNote('selected')).filePath).toBe('Inbox/selected.md');
  expect((await store.createNote('child', '', 'A/B')).filePath).toBe('A/B/child.md');
});

it('M05 publishes attachment hashes after the note and suppresses identical updates', async () => {
  const store = useNoteStore.getState();
  await store.initVault('neon-hashes');
  const note = await store.createNote('asset', '![image](assets/a.png)');
  const session = new SpaceManifestSession('test');
  const entry = buildManifestRecord(note);
  session.upsertEntry(entry);
  const attachmentHashes = { 'assets/a.png': 'a'.repeat(64) };
  session.upsertEntry({ ...entry, attachmentHashes });
  const synced = session.getEntry(note.id);
  expect(synced?.attachmentHashes).toEqual(attachmentHashes);
  session.upsertEntry({ ...entry, attachmentHashes, updatedAt: entry.updatedAt + 100 });
  expect(session.getEntry(note.id)).toEqual(synced);
  session.destroy();
});

// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { useNoteStore as notes } from './noteStore';
import { useFolderSyncStore as sync } from '../features/sync/folderSyncStore';
import { spaceManifestManager as spaces } from '../features/sync/spaceManifest';
import { useTrashAndHistoryStore as history } from '../features/history/trashAndHistoryStore';
import { restoreTrashedNote } from '../features/history/restoreTrashedNote';
import { buildVaultBackupBundle, restoreVaultBackup } from '../features/backup/googleDriveBackup';
import { vaultAdapter } from '../lib/vaultAdapter';
import { buildManifestRecord } from './vaultSyncHelpers';
import { pendingChange } from './manifestChanges';

afterEach(() => {
  spaces.disconnectAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function setup(path: string) {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  const s = notes.getState();
  await s.initVault(path);
  const vaultId = notes.getState().vaultId!;
  const spaceId = 'shared-' + path;
  sync.getState().setFolderSyncMode('team', 'cloud_shared', { spaceId, role: 'editor' });
  const doc = await s.createNote('abc', 'before', 'team');
  const remote = buildManifestRecord(doc);
  const reopen = async () => {
    await s.initVault(path + '-other');
    await s.initVault(path);
  };
  const reconcile = (entry = remote) =>
    s.reconcileSpaceManifest({ vaultId, spaceId, entries: [entry], isInitial: true });
  return { s, doc, vaultId, spaceId, remote, reopen, reconcile };
}

it('keeps offline edits and metadata when an older manifest arrives after reopening', async () => {
  const { s, doc, vaultId, spaceId, reopen, reconcile } = await setup('offline-edit');
  await s.saveNoteContent(doc.id, 'offline edit');
  await s.updateMetadata(doc.id, { tags: ['local'] }, true);
  await reopen();
  await reconcile();
  expect((await vaultAdapter.readNote(doc.filePath)).content).toBe('offline edit');
  expect(notes.getState().metadataRecords[0].tags).toEqual(['local']);
  expect(pendingChange(vaultId, spaceId, doc.id)?.kind).toBe('edit');
  await reconcile(buildManifestRecord(notes.getState().notes[0], notes.getState().metadataRecords[0]));
  expect(pendingChange(vaultId, spaceId, doc.id)).toBeUndefined();
});

it('keeps unsent edits when cached updates or deletions have a later timestamp', async () => {
  const { s, doc, vaultId, spaceId, remote, reopen } = await setup('cached-update');
  await s.saveNoteContent(doc.id, 'pending draft');
  await reopen();
  const updatedAt = Date.now() + 60_000;
  for (const deletedAt of [null, updatedAt]) {
    await s.reconcileSpaceManifest({
      vaultId, spaceId, isInitial: true, fromCache: true,
      entries: [{ ...remote, updatedAt, deletedAt }],
    });
    expect((await vaultAdapter.readNote(doc.filePath)).content).toBe('pending draft');
    expect(pendingChange(vaultId, spaceId, doc.id)?.kind).toBe('edit');
    expect(notes.getState().notes).toHaveLength(1);
  }
});

it('removes personal metadata and attachment references from new deletion records', async () => {
  const { s, doc, spaceId, remote } = await setup('delete-metadata');
  const session = spaces.getSession(spaceId)!;
  session.upsertEntry({
    ...remote, status: '완료', dueDate: '2027-02-09', assignee: '김',
    tags: ['private'], attachmentHashes: { 'file.pdf': 'hash' },
  });
  await s.deleteNote(doc.id);
  const deleted = session.getEntry(doc.id);
  expect(deleted).toMatchObject({
    id: doc.id, content: '', title: '', status: '대기', dueDate: null,
    assignee: null, tags: [], deletedAt: expect.any(Number),
  });
  expect(deleted?.attachmentHashes).toBeUndefined();
});

it('replays an offline deletion instead of restoring a stale remote copy', async () => {
  const { s, doc, spaceId, reopen, reconcile } = await setup('offline-delete');
  await s.deleteNote(doc.id);
  await reopen();
  await reconcile();
  expect(notes.getState().notes).toHaveLength(0);
  expect(spaces.getSession(spaceId)?.getEntry(doc.id)).toMatchObject({content: '', title: '', deletedAt: expect.any(Number)});
});

it('ignores both stale updates and deletions from the previous space after a move', async () => {
  const { s, doc, remote, reopen, reconcile } = await setup('move-private');
  await s.moveNoteToFolder(doc.id, 'private');
  await reopen();
  await reconcile();
  await reconcile({ ...remote, deletedAt: Date.now() });
  expect((await vaultAdapter.readNote('private/abc.md')).id).toBe(doc.id);
  expect(notes.getState().notes).toHaveLength(1);
});

it('retains exclusion before a restored copy can be published', async () => {
  const { s, vaultId, spaceId } = await setup('trash-private');
  const local = await s.createNote('private', 'only here', 'team', true);
  await s.updateMetadata(local.id, { tags: ['secret'] });
  await s.deleteNote(local.id);
  const item = history.getState().getVaultTrash(vaultId)[0];
  sync.getState().setNoteExcluded(local.id, false, vaultId);
  const copy = await restoreTrashedNote(item, vaultId);
  expect(sync.getState().isNoteExcluded(copy.id, vaultId)).toBe(true);
  expect(spaces.getSession(spaceId)?.getEntry(copy.id)).toBeNull();
  expect(notes.getState().metadataRecords.find(m => m.noteId === copy.id)?.tags).toEqual(['secret']);
});

it('moves relative attachments, keeps the source asset and refreshes backlinks', async () => {
  const { s, vaultId } = await setup('move-asset');
  const bytes = Uint8Array.of(1, 2, 3);
  const asset = await vaultAdapter.saveAttachment('old/photo.md', 'pic.png', bytes, vaultId);
  const doc = await s.createNote('photo', '![pic](' + asset.markdownLink + ')', 'old');
  const ref = await s.createNote('link', '[[old/photo]]', null);
  await s.moveNoteToFolder(doc.id, 'new');
  expect(notes.getState().notes.find(n => n.id === ref.id)?.content).toBe('[[new/photo]]');
  await s.saveNoteContent(ref.id, 'updated');
  expect(Array.from(await vaultAdapter.readAttachmentBytes('new/' + asset.markdownLink, vaultId))).toEqual(Array.from(bytes));
  expect(Array.from(await vaultAdapter.readAttachmentBytes(asset.relPath, vaultId))).toEqual(Array.from(bytes));
  await expect(buildVaultBackupBundle('move-asset', notes.getState().notes, true, vaultId)).resolves.toMatchObject({ attachments: [{sizeBytes: 3}] });
});

it('preserves metadata, privacy and idempotency when restoring alongside a namesake', async () => {
  const { s, vaultId } = await setup('backup');
  const props = { status: '완료' as const, dueDate: '2027-02-09', assignee: '김', tags: ['paper'] };
  const doc = await s.createNote('same', '# same\noriginal', null, true);
  await s.updateMetadata(doc.id, props, true);
  const bundle = await buildVaultBackupBundle('backup', notes.getState().notes, false, vaultId);
  await s.initVault('restore');
  await s.createNote('same', 'existing', null);
  const dest = notes.getState().vaultId!;
  const restore = () => restoreVaultBackup(bundle, notes.getState(), s.createNote, dest);
  expect(await restore()).toBe(2);
  expect(await restore()).toBe(0);
  const saved = notes.getState().metadataRecords.find(m => m.title === 'same 2')!;
  expect(saved).toMatchObject(props);
  expect(sync.getState().isNoteExcluded(saved.noteId, dest)).toBe(true);
});

it('aborts deletion and restores the pending edit if the trash cannot be persisted', async () => {
  const { s, doc, vaultId, spaceId } = await setup('trash-quota');
  const original = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'linknote_trash_v1') throw new Error('quota');
    original.call(this, key, value);
  });
  await s.deleteNote(doc.id);
  expect(notes.getState().conflictMessage).toContain('휴지통');
  expect(await vaultAdapter.readNote(doc.filePath)).toEqual(doc);
  expect(pendingChange(vaultId, spaceId, doc.id)?.kind).toBe('edit');
  expect(spaces.getSession(spaceId)?.getEntry(doc.id)?.deletedAt).toBeNull();
});

it('does not move the note or publish a deletion when destination bytes conflict', async () => {
  const { s, vaultId, spaceId } = await setup('asset-conflict');
  const asset = await vaultAdapter.saveAttachment('team/n.md', 'file.png', Uint8Array.of(5), vaultId);
  const doc = await s.createNote('n', '![pic](' + asset.markdownLink + ')', 'team');
  await vaultAdapter.restoreAttachment('next/n.md', 'next/' + asset.markdownLink, Uint8Array.of(6), vaultId);
  await s.moveNoteToFolder(doc.id, 'next');
  expect(notes.getState().conflictMessage).toContain('이동 실패');
  expect(await vaultAdapter.readNote(doc.filePath)).toEqual(doc);
  expect(pendingChange(vaultId, spaceId, doc.id)?.kind).toBe('edit');
  expect(spaces.getSession(spaceId)?.getEntry(doc.id)?.deletedAt).toBeNull();
  expect(Array.from(await vaultAdapter.readAttachmentBytes('next/' + asset.markdownLink, vaultId))).toEqual([6]);
});

it('deletes a folder subtree and keeps its notes restorable', async () => {
  const { s, vaultId } = await setup('folder-trash');
  s.createFolder('archive/empty');
  const parent = await s.createNote('first', 'parent content', 'archive');
  const child = await s.createNote('second', 'child content', 'archive/2026');
  const sibling = await s.createNote('keep', 'separate', 'archive-old');
  s.setSelectedFolder('archive/2026');

  await s.deleteFolder('archive');
  expect(notes.getState().folders).toEqual(expect.arrayContaining(['archive-old', 'team']));
  expect(notes.getState().folders.some(path => path === 'archive' || path.startsWith('archive/'))).toBe(false);
  expect(notes.getState().selectedFolder).toBeNull();
  expect(notes.getState().notes).toContainEqual(sibling);

  const trash = history.getState().getVaultTrash(vaultId);
  expect(trash.map(item => item.originalNoteId)).toEqual(expect.arrayContaining([parent.id, child.id]));
  const restored = await restoreTrashedNote(trash.find(item => item.originalNoteId === child.id)!, vaultId);
  expect(restored).toMatchObject({ filePath: 'archive/2026/second.md', content: 'child content' });
});

it('blocks a folder deletion before moving notes when a descendant is read-only', async () => {
  const { s, doc, vaultId } = await setup('folder-trash-reader');
  s.createFolder('team/restricted');
  sync.getState().setFolderSyncMode('team/restricted', 'cloud_shared', { spaceId: 'restricted', role: 'reader' });

  await expect(s.deleteFolder('team')).rejects.toThrow('읽기 전용');
  expect(await vaultAdapter.readNote(doc.filePath)).toEqual(doc);
  expect(history.getState().getVaultTrash(vaultId)).toHaveLength(0);
});

it('stops a folder deletion when the trash cannot be saved and leaves its folders in place', async () => {
  const { s, doc, vaultId } = await setup('folder-trash-quota');
  s.createFolder('team/empty');
  const original = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'linknote_trash_v1') throw new Error('quota');
    original.call(this, key, value);
  });

  await expect(s.deleteFolder('team')).rejects.toThrow('휴지통을 저장할 수 없습니다');
  expect(await vaultAdapter.readNote(doc.filePath)).toEqual(doc);
  expect(notes.getState().folders).toContain('team/empty');
  expect(history.getState().getVaultTrash(vaultId)).toHaveLength(0);
});

it('renames the matching heading and filename together, rewriting wiki links once', async () => {
  const { s } = await setup('inline-title');
  const target = await s.createNote('초안', '# 초안\n\n본문\n\n# 별도 제목', 'meeting');
  const linked = await s.createNote('연결', '[[초안]]', 'meeting');
  await s.selectNote(target.id);

  await expect(s.renameActiveNote('회의록', target.id)).resolves.toBe(1);
  const renamed = await vaultAdapter.readNote('meeting/회의록.md');
  expect(renamed).toMatchObject({ id: target.id, title: '회의록', content: '# 회의록\n\n본문\n\n# 별도 제목' });
  expect((await vaultAdapter.readNote(linked.filePath)).content).toBe('[[회의록]]');
});

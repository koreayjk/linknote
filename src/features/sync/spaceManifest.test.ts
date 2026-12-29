import { beforeEach, describe, expect, it } from 'vitest';
import { useFolderSyncStore } from './folderSyncStore';
import { spaceManifestManager, type ManifestNoteRecord } from './spaceManifest';
import { useNoteStore } from '../../stores/noteStore';

describe('SpaceManifest multi-device lifecycle sync', () => {
  beforeEach(async () => {
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
    spaceManifestManager.disconnectAll();
  });

  it('propagates remote note creation, updates, and full deletion across devices without conflict copies', async () => {
    await useNoteStore.getState().initVault('~/Documents/LinkNote-Manifest-Test');
    const vaultId = useNoteStore.getState().vaultId!;
    useFolderSyncStore.getState().setAllFoldersSyncMode(
      ['회의록'],
      'cloud_private',
      { vaultId, spaceId: 'personal-test-123', role: 'admin' }
    );

    // 1. Remote device creates a new note in '회의록'
    const remoteCreated: ManifestNoteRecord = {
      id: 'remote-note-99',
      filePath: '회의록/원격 회의 노트.md',
      folderPath: '회의록',
      title: '원격 회의 노트',
      content: '# 원격 회의 노트\n\n첫 번째 원격 본문',
      status: '진행중',
      dueDate: '2026-12-25',
      assignee: '이팀장',
      tags: ['동기화'],
      deletedAt: null,
      updatedAt: Date.now() + 1000,
    };

    await useNoteStore.getState().reconcileSpaceManifest({
      vaultId,
      spaceId: 'personal-test-123',
      entries: [remoteCreated],
      isInitial: false,
    });

    const afterCreate = useNoteStore.getState();
    expect(afterCreate.notes.map((n) => n.id)).toContain('remote-note-99');
    expect(afterCreate.notes[0].title).toBe('원격 회의 노트');
    expect(afterCreate.metadataRecords[0].status).toBe('진행중');
    expect(useFolderSyncStore.getState().conflicts.length).toBe(0);

    // 2. Remote device deletes that note (tombstone)
    await useNoteStore.getState().reconcileSpaceManifest({
      vaultId,
      spaceId: 'personal-test-123',
      entries: [{ ...remoteCreated, deletedAt: Date.now() + 5000, updatedAt: Date.now() + 5000 }],
      isInitial: false,
    });

    expect(useNoteStore.getState().notes.length).toBe(0);
  });

  it('wipes all 4 default notes on Device B when Device A already deleted them', async () => {
    await useNoteStore.getState().initVault('~/Documents/LinkNote-Demo');
    const state1 = useNoteStore.getState();
    const vaultId = state1.vaultId!;
    expect(state1.notes.length).toBe(4);

    useFolderSyncStore.getState().setAllFoldersSyncMode(
      state1.folders,
      'cloud_private',
      { vaultId, spaceId: 'personal-wipe-test', role: 'admin' }
    );

    const tombstones: ManifestNoteRecord[] = state1.notes.map((n, i) => ({
      id: n.id,
      filePath: n.filePath,
      folderPath: n.filePath.includes('/') ? n.filePath.split('/')[0] : '',
      title: n.title,
      content: '',
      status: '대기',
      dueDate: null,
      assignee: null,
      tags: [],
      deletedAt: Date.now() + 5000 + i,
      updatedAt: Date.now() + 5000 + i,
    }));

    await useNoteStore.getState().reconcileSpaceManifest({
      vaultId,
      spaceId: 'personal-wipe-test',
      entries: tombstones,
      isInitial: true,
    });

    expect(useNoteStore.getState().notes.length).toBe(0);
    expect(useNoteStore.getState().activeNoteId).toBeNull();
  });
});

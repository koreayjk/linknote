import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFolderSyncStore, folderSyncStorageKey } from './folderSyncStore';
import { spaceManifestManager, type ManifestNoteRecord } from './spaceManifest';
import { syncManager } from './yjsBridge';
import { useNoteStore } from '../../stores/noteStore';

describe('Auto-sync default & data-safety invariants (T-01 ~ T-09)', () => {
  beforeEach(async () => {
    await useFolderSyncStore.getState().logout();
    useFolderSyncStore.setState({
      folders: {},
      vaultAutoSync: {},
      primarySyncedVaultId: null,
      lastSyncedEmailByVault: {},
      conflicts: [],
      pendingVaultSyncPrompt: null,
    });
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
    spaceManifestManager.disconnectAll();
    syncManager.disconnectAll();
  });

  afterEach(async () => {
    await useFolderSyncStore.getState().logout();
    useFolderSyncStore.setState({
      folders: {},
      vaultAutoSync: {},
      primarySyncedVaultId: null,
      lastSyncedEmailByVault: {},
      conflicts: [],
      pendingVaultSyncPrompt: null,
    });
    spaceManifestManager.disconnectAll();
    syncManager.disconnectAll();
  });

  it('[T-01] stays completely local_only when logged out', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-t01');
    const vaultId = useNoteStore.getState().vaultId!;
    const store = useFolderSyncStore.getState();

    expect(store.getFolderConfig('', vaultId).syncMode).toBe('local_only');
    expect(store.getFolderConfig('회의록', vaultId).syncMode).toBe('local_only');
    expect(store.isFolderSynced('새폴더', vaultId)).toBe(false);
  });

  it('[T-02] auto-syncs root, existing folders, and brand-new folders immediately after login', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-t02');
    const vaultId = useNoteStore.getState().vaultId!;
    const loginRes = await useFolderSyncStore.getState().quickLogin('tester@example.com', '테스터');

    const store = useFolderSyncStore.getState();
    const rootCfg = store.getFolderConfig('', vaultId);
    const existingCfg = store.getFolderConfig('회의록', vaultId);
    const brandNewCfg = store.getFolderConfig('아이디어/2026', vaultId);

    expect(rootCfg.syncMode).toBe('cloud_private');
    expect(rootCfg.spaceId).toBe(loginRes.personalSpaceId);
    expect(existingCfg.syncMode).toBe('cloud_private');
    expect(existingCfg.spaceId).toBe(loginRes.personalSpaceId);
    expect(brandNewCfg.syncMode).toBe('cloud_private');
    expect(brandNewCfg.spaceId).toBe(loginRes.personalSpaceId);
    expect(store.isFolderSynced('', vaultId)).toBe(true);
    expect(store.isFolderSynced('아이디어/2026', vaultId)).toBe(true);
  });

  it('switches one folder between local, personal and team storage', async () => {
    const notes = useNoteStore.getState();
    await notes.initVault('/tmp/folder-storage-options');
    const vaultId = useNoteStore.getState().vaultId!;
    const sync = useFolderSyncStore.getState();
    useFolderSyncStore.setState({
      userEmail: 'storage@example.com',
      authToken: 'test-session',
      personalSpaceId: 'personal-storage',
      defaultSpaceId: 'team-storage',
    });
    sync.setVaultAutoSync(vaultId, false);

    await notes.toggleFolderExcluded('회의록', true);
    expect(sync.getFolderConfig('회의록', vaultId).syncMode).toBe('local_only');

    await notes.setFolderCloudMode('회의록', 'cloud_private');
    expect(sync.getFolderConfig('회의록', vaultId)).toMatchObject({
      syncMode: 'cloud_private', spaceId: 'personal-storage', excluded: false,
    });
    expect(sync.getFolderConfig('개인', vaultId).syncMode).toBe('local_only');

    await notes.setFolderCloudMode('회의록', 'cloud_shared');
    expect(sync.getFolderConfig('회의록', vaultId)).toMatchObject({
      syncMode: 'cloud_shared', spaceId: 'team-storage',
    });

    await notes.toggleFolderExcluded('회의록', true);
    await expect(notes.setFolderCloudMode('회의록/하위', 'cloud_private')).rejects.toThrow('상위 폴더');
    expect(sync.getFolderConfig('회의록', vaultId)).toMatchObject({
      syncMode: 'local_only', previousSpaceId: 'team-storage',
    });
  });

  it('[T-04] inherits ancestor folder exclusion to subfolders while keeping root exclusion isolated', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-t04');
    const vaultId = useNoteStore.getState().vaultId!;
    await useFolderSyncStore.getState().quickLogin('privacy@example.com');

    // Exclude parent folder '개인'
    await useNoteStore.getState().toggleFolderExcluded('개인', true);
    const store = useFolderSyncStore.getState();

    const parentCfg = store.getFolderConfig('개인', vaultId);
    const childCfg = store.getFolderConfig('개인/일기/2026', vaultId);
    const siblingCfg = store.getFolderConfig('회의록', vaultId);

    expect(parentCfg.syncMode).toBe('local_only');
    expect(parentCfg.excluded).toBe(true);
    expect(childCfg.syncMode).toBe('local_only');
    expect(childCfg.excluded).toBe(true);
    expect(childCfg.excludedByAncestor).toBe('개인');
    expect(siblingCfg.syncMode).toBe('cloud_private');

    // Exclude root '' -> MUST NOT leak into named folder '회의록'
    await useNoteStore.getState().toggleFolderExcluded('', true);
    const afterRootExclude = useFolderSyncStore.getState();
    expect(afterRootExclude.getFolderConfig('', vaultId).syncMode).toBe('local_only');
    expect(afterRootExclude.getFolderConfig('', vaultId).excluded).toBe(true);
    expect(afterRootExclude.getFolderConfig('회의록', vaultId).syncMode).toBe('cloud_private');

    // Re-enabling '개인' restores auto-sync for both parent and descendants
    await useNoteStore.getState().toggleFolderExcluded('개인', false);
    expect(useFolderSyncStore.getState().getFolderConfig('개인/일기/2026', vaultId).syncMode).toBe(
      'cloud_private'
    );
  });

  it('[T-05] preserves newer local offline edits instead of overwriting them with stale manifest entries', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-t05');
    const vaultId = useNoteStore.getState().vaultId!;
    const { personalSpaceId } = await useFolderSyncStore
      .getState()
      .quickLogin('offline@example.com');

    const created = await useNoteStore
      .getState()
      .createNote('오프라인 메모', '# 오프라인 메모\n\n초기 내용', '회의록');

    // Edit locally while manifest WS is disconnected (offlineDirtyNoteIds tracks this)
    await useNoteStore
      .getState()
      .saveNoteContent(created.id, '# 오프라인 메모\n\n최신 오프라인 수정본');

    const latestLocal = useNoteStore.getState().notes.find((n) => n.id === created.id)!;

    // Older remote manifest entry arrives upon reconnect
    const staleRemote: ManifestNoteRecord = {
      id: created.id,
      filePath: created.filePath,
      folderPath: '회의록',
      title: created.title,
      content: '# 오프라인 메모\n\n구버전 원격 내용',
      status: '대기',
      dueDate: null,
      assignee: null,
      tags: [],
      deletedAt: null,
      updatedAt: latestLocal.updatedAt - 10_000,
    };

    await useNoteStore.getState().reconcileSpaceManifest({
      vaultId,
      spaceId: personalSpaceId,
      entries: [staleRemote],
      isInitial: true,
    });

    const afterReconcile = useNoteStore.getState().notes.find((n) => n.id === created.id)!;
    expect(afterReconcile.content).toContain('최신 오프라인 수정본');
    expect(useFolderSyncStore.getState().conflicts.length).toBe(0);
  });

  it('[T-07] immediately disconnects all Yjs and Manifest sessions on logout and folder exclusion', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-t07');
    const vaultId = useNoteStore.getState().vaultId!;
    const { personalSpaceId } = await useFolderSyncStore
      .getState()
      .quickLogin('logout@example.com');

    const note = await useNoteStore
      .getState()
      .createNote('비밀 메모', '# 비밀 메모\n\n내용', '비밀');
    spaceManifestManager.getOrCreateSession(personalSpaceId);
    const docSession = syncManager.getOrCreateSession({ vaultId, noteId: note.id });
    expect(docSession.isDisposed).toBe(false);
    expect(spaceManifestManager.sessionCount).toBe(1);

    // Excluding folder '비밀' immediately disposes its active Yjs session
    await useNoteStore.getState().toggleFolderExcluded('비밀', true);
    expect(docSession.isDisposed).toBe(true);

    // Logout immediately tears down all manifest & doc sessions
    const otherNote = await useNoteStore
      .getState()
      .createNote('일반 메모', '# 일반 메모\n\n내용', '회의록');
    const otherSession = syncManager.getOrCreateSession({ vaultId, noteId: otherNote.id });
    spaceManifestManager.getOrCreateSession(personalSpaceId);
    expect(otherSession.isDisposed).toBe(false);

    await useNoteStore.getState().handleSyncLogout();
    expect(otherSession.isDisposed).toBe(true);
    expect(spaceManifestManager.sessionCount).toBe(0);
    expect(syncManager.sessionCount).toBe(0);
    expect(useFolderSyncStore.getState().userEmail).toBeNull();
  });

  it('[T-08] applies remote team-shared folder policies without overriding local exclusions', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-t08');
    const vaultId = useNoteStore.getState().vaultId!;
    await useFolderSyncStore.getState().quickLogin('team@example.com');

    // Locally exclude '비밀'
    await useNoteStore.getState().toggleFolderExcluded('비밀', true);

    const changed = useFolderSyncStore.getState().applyRemoteSharedPolicies(vaultId, [
      {
        folderPath: '회의록',
        syncMode: 'cloud_shared',
        spaceId: 'team-space',
        updatedAt: Date.now() + 1000,
      },
      {
        folderPath: '비밀',
        syncMode: 'cloud_shared',
        spaceId: 'team-space',
        updatedAt: Date.now() + 1000,
      },
    ]);

    expect(changed).toBe(true);
    const store = useFolderSyncStore.getState();
    expect(store.getFolderConfig('회의록', vaultId).syncMode).toBe('cloud_shared');
    expect(store.getFolderConfig('회의록', vaultId).spaceId).toBe('team-space');
    // Local exclusion invariant MUST win over remote team policy
    expect(store.getFolderConfig('비밀', vaultId).syncMode).toBe('local_only');
    expect(store.getFolderConfig('비밀', vaultId).excluded).toBe(true);
  });

  it('[T-09] prevents unintended auto-merge when switching to a secondary local vault', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-vault-primary');
    const primaryVaultId = useNoteStore.getState().vaultId!;
    await useFolderSyncStore.getState().quickLogin('multi@example.com');

    expect(useFolderSyncStore.getState().isFolderSynced('회의록', primaryVaultId)).toBe(true);

    // Open a completely separate second local vault while signed in
    await useNoteStore.getState().initVault('/tmp/auto-sync-vault-secondary');
    const secondaryVaultId = useNoteStore.getState().vaultId!;
    expect(secondaryVaultId).not.toBe(primaryVaultId);

    const store = useFolderSyncStore.getState();
    // Secondary vault defaults to paused (local_only) with a confirmation prompt
    expect(store.pendingVaultSyncPrompt?.vaultId).toBe(secondaryVaultId);
    expect(store.getFolderConfig('회의록', secondaryVaultId).syncMode).toBe('local_only');
    expect(store.isFolderSynced('회의록', secondaryVaultId)).toBe(false);

    // User explicitly opts in -> auto-sync activates for secondary vault too
    store.setVaultAutoSync(secondaryVaultId, true);
    expect(useFolderSyncStore.getState().pendingVaultSyncPrompt).toBeNull();
    expect(useFolderSyncStore.getState().getFolderConfig('회의록', secondaryVaultId).syncMode).toBe(
      'cloud_private'
    );
  });

  it('[T-03] cleanly handles legacy local_only keys when excluded is not true', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-t03');
    const vaultId = useNoteStore.getState().vaultId!;
    await useFolderSyncStore.getState().quickLogin('migrate@example.com');

    // Simulate a legacy v2 local_only entry (without excluded: true)
    const legacyKey = folderSyncStorageKey(vaultId, '회의록');
    useFolderSyncStore.setState((s) => ({
      folders: {
        ...s.folders,
        [legacyKey]: {
          folderPath: '회의록',
          syncMode: 'local_only',
          spaceId: null,
          updatedAt: 1,
        },
      },
    }));

    // Because excluded !== true, signed-in auto-sync default still kicks in!
    expect(useFolderSyncStore.getState().getFolderConfig('회의록', vaultId).syncMode).toBe(
      'cloud_private'
    );
  });

  it('[Note-level exclusion + createFolder] excludes a single note without blocking sibling notes and persists empty folders', async () => {
    await useNoteStore.getState().initVault('/tmp/auto-sync-note-level');
    const vaultId = useNoteStore.getState().vaultId!;
    const { personalSpaceId } = await useFolderSyncStore
      .getState()
      .quickLogin('note-excl@example.com');

    // Create empty folder via UI helper -> appears in folders & gets selected
    const createdFolder = useNoteStore.getState().createFolder('개인 메모');
    expect(createdFolder).toBe('개인 메모');
    expect(useNoteStore.getState().folders).toContain('개인 메모');
    expect(useNoteStore.getState().selectedFolder).toBe('개인 메모');

    const secretNote = await useNoteStore
      .getState()
      .createNote('비밀 노트', '# 비밀 노트\n\n로컬 전용 내용', '개인 메모');
    const normalNote = await useNoteStore
      .getState()
      .createNote('일반 노트', '# 일반 노트\n\n공유 가능', '개인 메모');

    const secretSession = syncManager.getOrCreateSession({ vaultId, noteId: secretNote.id });
    expect(secretSession.isDisposed).toBe(false);

    // Exclude ONLY secretNote
    await useNoteStore.getState().toggleNoteExcluded(secretNote.id, true);
    expect(secretSession.isDisposed).toBe(true);
    expect(useFolderSyncStore.getState().isNoteExcluded(secretNote.id, vaultId)).toBe(true);
    expect(useFolderSyncStore.getState().isNoteSynced(secretNote.id, '개인 메모', vaultId)).toBe(
      false
    );
    // Sibling note in the SAME folder stays auto-synced!
    expect(useFolderSyncStore.getState().isNoteSynced(normalNote.id, '개인 메모', vaultId)).toBe(
      true
    );

    // Remote manifest update targeting the excluded note is ignored locally
    await useNoteStore.getState().reconcileSpaceManifest({
      vaultId,
      spaceId: personalSpaceId,
      entries: [
        {
          id: secretNote.id,
          filePath: secretNote.filePath,
          folderPath: '개인 메모',
          title: secretNote.title,
          content: '원격 덮어쓰기 시도',
          status: '대기',
          dueDate: null,
          assignee: null,
          tags: [],
          deletedAt: null,
          updatedAt: Date.now() + 9999,
        },
      ],
      isInitial: false,
    });
    const reloadedSecret = useNoteStore.getState().notes.find((n) => n.id === secretNote.id)!;
    expect(reloadedSecret.content).toContain('로컬 전용 내용');
  });
});

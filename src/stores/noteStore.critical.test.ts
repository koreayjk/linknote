import { describe, expect, it } from 'vitest';
import { useFolderSyncStore } from '../features/sync/folderSyncStore';
import { syncManager } from '../features/sync/yjsBridge';
import { VaultMismatchError, vaultAdapter } from '../lib/vaultAdapter';
import { useNoteStore } from './noteStore';

describe('Critical regressions (01, 02, 04) in noteStore & vaultAdapter', () => {
  it('[Critical 01] repeated createNote("새 노트") never overwrites existing note content', async () => {
    await useNoteStore.getState().initVault('/tmp/critical-01-vault');

    const first = await useNoteStore
      .getState()
      .createNote('새 노트', '# 새 노트\n\n절대 유실되면 안 되는 첫 메모', 'Inbox');
    expect(first.filePath).toBe('Inbox/새 노트.md');

    const second = await useNoteStore.getState().createNote('새 노트', undefined, 'Inbox');
    const third = await useNoteStore.getState().createNote('새 노트', undefined, 'Inbox');

    expect(second.filePath).toBe('Inbox/새 노트 2.md');
    expect(third.filePath).toBe('Inbox/새 노트 3.md');

    const notes = useNoteStore.getState().notes;
    const reloadedFirst = notes.find((n) => n.id === first.id);
    expect(reloadedFirst?.content).toContain('절대 유실되면 안 되는 첫 메모');
  });

  it('[Critical 02] saving body and title edits preserves all existing frontmatter metadata', async () => {
    await useNoteStore.getState().initVault('/tmp/critical-02-vault');

    const initialRaw = `---
status: "진행중"
due_date: "2026-12-25"
assignee: "김간사"
tags: ["선교", "크리스마스"]
custom_field: "must-survive"
---
# 초기 제목

초기 본문`;

    const created = await useNoteStore
      .getState()
      .createNote('초기 제목', initialRaw, '사역');
    useNoteStore.getState().selectNote(created.id);

    // Body edit + title edit through normal editor flow
    await useNoteStore
      .getState()
      .updateActiveContent('# 변경된 제목\n\n새로 수정한 본문입니다.', '변경된 제목');

    const meta = useNoteStore
      .getState()
      .metadataRecords.find((m) => m.noteId === created.id);
    expect(meta).toBeDefined();
    expect(meta?.title).toBe('변경된 제목');
    expect(meta?.status).toBe('진행중');
    expect(meta?.dueDate).toBe('2026-12-25');
    expect(meta?.assignee).toBe('김간사');
    expect(meta?.tags).toEqual(['선교', '크리스마스']);
  });

  it('[Critical 04 & High 05] isolates folder sync configs per Vault, tears down sessions on switch, and blocks stale writes', async () => {
    await useNoteStore.getState().initVault('/tmp/critical-04-vault-A');
    const vaultAId = useNoteStore.getState().vaultId!;
    useFolderSyncStore.getState().setFolderSyncMode('공유', 'cloud_shared', {
      spaceId: 'mission',
      role: 'editor',
    });
    expect(useFolderSyncStore.getState().isFolderSynced('공유', vaultAId)).toBe(true);

    const noteA = await useNoteStore
      .getState()
      .createNote('회의록', '# 회의록\n\nVault A 원본', '공유');
    useNoteStore.getState().selectNote(noteA.id);

    const sessionA = syncManager.getSession(vaultAId, noteA.id);
    expect(sessionA).toBeDefined();
    expect(sessionA?.isDisposed).toBe(false);

    // Switch to Vault B
    await useNoteStore.getState().initVault('/tmp/critical-04-vault-B');
    const vaultBId = useNoteStore.getState().vaultId!;
    expect(vaultBId).not.toBe(vaultAId);

    // High 05: Same folder name ('공유') in Vault B MUST default to local_only!
    expect(useFolderSyncStore.getState().getFolderConfig('공유').syncMode).toBe('local_only');
    expect(useFolderSyncStore.getState().isFolderSynced('공유', vaultBId)).toBe(false);
    // Vault A's setting remains intact when queried for vaultAId
    expect(useFolderSyncStore.getState().getFolderConfig('공유', vaultAId).syncMode).toBe(
      'cloud_shared'
    );

    // Old Vault A session must be immediately disposed
    expect(sessionA?.isDisposed).toBe(true);

    // Any delayed write carrying Vault A's vaultId MUST fail with VaultMismatchError
    await expect(
      vaultAdapter.createNote({
        vaultId: vaultAId,
        folderPath: '공유',
        title: '오염 노트',
        content: 'Vault A 콜백',
      })
    ).rejects.toBeInstanceOf(VaultMismatchError);

    expect(useNoteStore.getState().notes).toHaveLength(0);
  });

  it('[High 06] never persists authToken in plaintext localStorage', async () => {
    await useNoteStore.getState().initVault('/tmp/high-06-vault');
    await useFolderSyncStore.getState().setAuthToken('super-secret-bearer-token');
    expect(useFolderSyncStore.getState().authToken).toBe('super-secret-bearer-token');

    if (typeof localStorage !== 'undefined') {
      const persisted = localStorage.getItem('linknote_folder_sync_v2') ?? '';
      expect(persisted).not.toContain('super-secret-bearer-token');
      expect(persisted).not.toContain('authToken');
    }
    await useFolderSyncStore.getState().setAuthToken('');
  });

  it('[High 08] saveNoteContent saves captured (noteId, markdown) to original note even after switching activeNoteId', async () => {
    await useNoteStore.getState().initVault('/tmp/high-08-vault');
    const noteA = await useNoteStore.getState().createNote('노트A', '# 노트A\n\n초기A');
    const noteB = await useNoteStore.getState().createNote('노트B', '# 노트B\n\n초기B');
    useNoteStore.getState().selectNote(noteB.id);

    // Flush delayed edit captured for noteA while noteB is now active
    await useNoteStore.getState().saveNoteContent(noteA.id, '# 노트A\n\n마지막 편집본A');

    const latestA = useNoteStore.getState().notes.find((n) => n.id === noteA.id);
    const latestB = useNoteStore.getState().notes.find((n) => n.id === noteB.id);
    expect(latestA?.content).toContain('마지막 편집본A');
    expect(latestB?.content).toContain('초기B');
  });

  it('[High 10] updateMetadata refreshes note contentHash immediately so consecutive body edit succeeds without conflict', async () => {
    await useNoteStore.getState().initVault('/tmp/high-10-vault');
    const note = await useNoteStore
      .getState()
      .createNote('사역 항목', '---\nstatus: "대기"\n---\n# 사역 항목\n\n본문');
    useNoteStore.getState().selectNote(note.id);
    const hashBefore = note.contentHash;

    await useNoteStore.getState().updateMetadata(note.id, {
      status: '진행중',
      assignee: '김간사',
    });

    const afterMeta = useNoteStore.getState().notes.find((n) => n.id === note.id)!;
    expect(afterMeta.contentHash).not.toBe(hashBefore);

    // Consecutive body edit right after metadata save MUST succeed with no conflictMessage!
    await useNoteStore.getState().updateActiveContent('# 사역 항목\n\n연속 본문 편집');
    expect(useNoteStore.getState().conflictMessage).toBeNull();
    const afterBody = useNoteStore.getState().notes.find((n) => n.id === note.id)!;
    expect(afterBody.content).toContain('연속 본문 편집');
  });

  it('[High 07 & 12] applyRemoteNoteChange validates hash (preserving external edits on conflict), supports empty "", and applies metadata', async () => {
    await useNoteStore.getState().initVault('/tmp/high-07-12-vault');
    const vaultId = useNoteStore.getState().vaultId!;
    const note = await useNoteStore
      .getState()
      .createNote('공동노트', '---\nstatus: "대기"\n---\n# 공동노트\n\n초기 본문', '공유');
    useNoteStore.getState().selectNote(note.id);

    // 1. Simulate external disk edit behind noteStore's back (stale contentHash in store!)
    await vaultAdapter.saveNote(
      note.filePath,
      undefined,
      '# 공동노트\n\n외부 에디터 수정본',
      note.id,
      note.contentHash,
      vaultId
    );

    // 2. Remote change arrives -> MUST detect SaveConflictError, preserve external edit as conflict copy, AND apply remote content + metadata!
    await useNoteStore.getState().applyRemoteNoteChange({
      vaultId,
      noteId: note.id,
      remoteContent: '',
      remoteMeta: { status: '완료', assignee: '박리더' },
    });

    const updatedNote = useNoteStore.getState().notes.find((n) => n.id === note.id)!;
    const updatedMeta = useNoteStore
      .getState()
      .metadataRecords.find((m) => m.noteId === note.id)!;
    expect(updatedNote.content).toBe('');
    expect(updatedMeta.status).toBe('완료');
    expect(updatedMeta.assignee).toBe('박리더');

    // External edit was preserved in a conflict copy!
    const conflicts = useFolderSyncStore.getState().conflicts;
    expect(conflicts.some((c) => c.diskContent.includes('외부 에디터 수정본'))).toBe(true);
  });
});

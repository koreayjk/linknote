import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import {
  SyncManager,
  YjsNoteSession,
  buildWsUrl,
  decodeFrame,
  detectExternalDiskConflict,
  encodeFrame,
  redactUrlSecrets,
  TAG_SYNC_STEP1,
  TAG_SYNC_STEP2,
  TAG_UPDATE,
} from './yjsBridge';

/**
 * Simulates the exact YjsRoom server handshake from `sync-server/src/yjsRoom.ts`:
 * 1. Server sends STEP1(serverStateVector) -> client replies STEP2(clientDiff)
 * 2. Client sends STEP1(clientStateVector) -> server replies STEP2(serverDiff)
 * 3. If client emits an initial bootstrap UPDATE (when server was empty), server applies it.
 */
function runServerHandshake(serverDoc: Y.Doc, client: YjsNoteSession): void {
  // 1. Server -> Client: STEP1
  const serverStep1 = encodeFrame(TAG_SYNC_STEP1, Y.encodeStateVector(serverDoc));
  const clientStep2Frame = client.handleRemoteFrame(serverStep1);
  if (clientStep2Frame) {
    const decoded = decodeFrame(clientStep2Frame);
    if (decoded && decoded.tag === TAG_SYNC_STEP2) {
      Y.applyUpdate(serverDoc, decoded.payload, 'client');
    }
  }

  // 2. Client -> Server: STEP1
  const clientStep1 = decodeFrame(client.createStep1Frame())!;
  const serverUpdate = Y.encodeStateAsUpdate(serverDoc, clientStep1.payload);
  const bootstrapFrame = client.handleRemoteFrame(
    encodeFrame(TAG_SYNC_STEP2, serverUpdate)
  );

  // 3. If server was empty and client bootstrapped initial text, apply UPDATE to server
  if (bootstrapFrame) {
    const decoded = decodeFrame(bootstrapFrame);
    if (decoded && decoded.tag === TAG_UPDATE) {
      Y.applyUpdate(serverDoc, decoded.payload, 'client-bootstrap');
    }
  }
}

describe('yjsBridge', () => {
  it('converges two offline/online peers via binary sync frames without losing edits', () => {
    const peerA = new YjsNoteSession({ noteId: 'doc-1' });
    peerA.bootstrapBrandNewNote('초기 기도제목\n');
    const peerB = new YjsNoteSession({ noteId: 'doc-1' });

    // Sync initial state A -> B
    const step1FromB = peerB.createStep1Frame();
    const step2FromA = peerA.handleRemoteFrame(step1FromB);
    expect(step2FromA).not.toBeNull();
    peerB.handleRemoteFrame(step2FromA!);
    expect(peerB.getContent()).toBe('초기 기도제목\n');

    // Offline edit on A and simultaneous metadata update on B
    const updateA = peerA.applyLocalContent('초기 기도제목\n- 전도팀 축복\n');
    const updateB = peerB.applyLocalMetadata({ status: '진행중', assignee: '김간사' });
    expect(updateA).not.toBeNull();
    expect(updateB).not.toBeNull();

    // Exchange frames when back online
    peerB.handleRemoteFrame(encodeFrame(TAG_UPDATE, updateA!));
    peerA.handleRemoteFrame(encodeFrame(TAG_UPDATE, updateB!));

    expect(peerB.getContent()).toBe('초기 기도제목\n- 전도팀 축복\n');
    expect(peerA.getMetadata()).toMatchObject({
      status: '진행중',
      assignee: '김간사',
    });

    const decoded = decodeFrame(encodeFrame(TAG_SYNC_STEP1, new Uint8Array([1, 2])));
    expect(decoded?.tag).toBe(TAG_SYNC_STEP1);
  });

  it('[Critical 03] never duplicates document body across repeated session recreations or multi-device joins', () => {
    const serverDoc = new Y.Doc();
    let persistedDevice1: Uint8Array | null = null;

    // 1st session: initial upload of "회의록" to an empty server room
    const session1 = new YjsNoteSession({
      vaultId: 'vault-1',
      noteId: 'note-meeting',
      pendingDiskContent: '회의록',
      onPersist: (blob) => {
        persistedDevice1 = blob;
      },
    });
    // Before handshake, Y.Doc itself has NOT created duplicate CRDT operations yet
    expect(session1.doc.getText('content').toString()).toBe('');
    runServerHandshake(serverDoc, session1);
    expect(serverDoc.getText('content').toString()).toBe('회의록');
    expect(session1.getContent()).toBe('회의록');
    expect(persistedDevice1).not.toBeNull();

    // 2nd session: app restart on Device 1 (restores persisted binary Yjs state)
    const session2 = new YjsNoteSession({
      vaultId: 'vault-1',
      noteId: 'note-meeting',
      persistedState: persistedDevice1,
      pendingDiskContent: '회의록',
    });
    runServerHandshake(serverDoc, session2);
    expect(serverDoc.getText('content').toString()).toBe('회의록');
    expect(session2.getContent()).toBe('회의록');

    // 3rd session: brand-new Device 2 WITHOUT persisted Yjs state, holding same "회의록" on disk
    const session3 = new YjsNoteSession({
      vaultId: 'vault-2',
      noteId: 'note-meeting',
      persistedState: null,
      pendingDiskContent: '회의록',
    });
    runServerHandshake(serverDoc, session3);
    expect(serverDoc.getText('content').toString()).toBe('회의록');
    expect(session3.getContent()).toBe('회의록');
    expect(session3.divergedBootstrapContent).toBeNull();

    // 4th session: Device 3 WITHOUT persisted Yjs state, holding divergent local draft "다른 초안"
    const session4 = new YjsNoteSession({
      vaultId: 'vault-3',
      noteId: 'note-meeting',
      persistedState: null,
      pendingDiskContent: '다른 초안',
    });
    runServerHandshake(serverDoc, session4);
    expect(serverDoc.getText('content').toString()).toBe('회의록');
    expect(session4.getContent()).toBe('회의록');
    expect(session4.divergedBootstrapContent).toBe('다른 초안');
  });

  it('[Critical 04] disposes all previous sessions on vault switch so stale frames are ignored', () => {
    const manager = new SyncManager();
    manager.switchVault('vault-a');
    const sessionA = manager.getOrCreateSession({
      vaultId: 'vault-a',
      noteId: 'doc-1',
    });
    sessionA.bootstrapBrandNewNote('Vault A 데이터');
    expect(sessionA.isDisposed).toBe(false);

    // Switch to Vault B
    manager.switchVault('vault-b');
    expect(sessionA.isDisposed).toBe(true);
    expect(manager.getSession('vault-a', 'doc-1')).toBeUndefined();

    // Any late local or remote mutation on disposed sessionA is a no-op
    expect(sessionA.applyLocalContent('오염 시도')).toBeNull();
    const otherDoc = new Y.Doc();
    otherDoc.getText('content').insert(0, '원격 오염');
    expect(
      sessionA.handleRemoteFrame(
        encodeFrame(TAG_UPDATE, Y.encodeStateAsUpdate(otherDoc))
      )
    ).toBeNull();
    expect(sessionA.getContent()).toBe('Vault A 데이터');
  });

  it('creates a conflict copy path instead of overwriting when disk hash diverged', () => {
    const noConflict = detectExternalDiskConflict({
      filePath: '선교회/회의.md',
      diskHash: 'abc',
      lastExportedHash: 'abc',
      diskContent: 'same',
    });
    expect(noConflict).toBeNull();

    const conflict = detectExternalDiskConflict({
      filePath: '선교회/회의.md',
      diskHash: 'external-edit',
      lastExportedHash: 'abc',
      diskContent: '외부 에디터 수정본',
      nowMs: 1700000000000,
    });
    expect(conflict).toEqual({
      conflictFilePath: '선교회/회의.conflict-1700000000000.md',
      diskContent: '외부 에디터 수정본',
    });
  });

  it('[High 06] builds ws/wss URLs with one-time ticket (never bearer token) and redacts secrets', () => {
    const url = buildWsUrl({
      serverUrl: 'https://sync.linknote.org/',
      spaceId: 'mission',
      folderId: '회의록',
      docId: 'doc-1',
      ticket: 'one-time-ticket.sig',
    });
    expect(url).toContain('wss://sync.linknote.org/spaces/mission/folders/');
    expect(url).toContain('ticket=one-time-ticket.sig');
    expect(url).not.toContain('token=');

    const redacted = redactUrlSecrets(url);
    expect(redacted).not.toContain('one-time-ticket.sig');
    expect(redacted).toContain('ticket=%5BREDACTED%5D');
  });

  it('[High 11] read-only YjsNoteSession never replies with STEP2 or bootstrap writes on server frames', () => {
    const serverDoc = new Y.Doc();
    serverDoc.getText('content').insert(0, '공유 공지사항');

    const reader = new YjsNoteSession({
      vaultId: 'vault-r',
      noteId: 'doc-ro',
      readOnly: true,
      pendingDiskContent: '로컬 초안',
    });

    // Even if a server sends STEP1, read-only client MUST NOT reply with STEP2
    const step1 = encodeFrame(TAG_SYNC_STEP1, Y.encodeStateVector(serverDoc));
    expect(reader.handleRemoteFrame(step1)).toBeNull();

    // Unidirectional server STEP2 populates reader cleanly without emitting UPDATE
    const step2 = encodeFrame(TAG_SYNC_STEP2, Y.encodeStateAsUpdate(serverDoc));
    expect(reader.handleRemoteFrame(step2)).toBeNull();
    expect(reader.getContent()).toBe('공유 공지사항');
    expect(reader.applyLocalContent('쓰기 시도')).toBeNull();
    expect(reader.applyLocalMetadata({ status: '완료' })).toBeNull();
  });

  it('[High 12] handles remote full-document deletion to empty string "" and remote metadata updates', () => {
    const editor = new YjsNoteSession({ noteId: 'doc-del' });
    editor.bootstrapBrandNewNote('기존 본문 내용');
    const peer = new YjsNoteSession({ noteId: 'doc-del' });

    const step2 = editor.handleRemoteFrame(peer.createStep1Frame())!;
    peer.handleRemoteFrame(step2);
    expect(peer.getContent()).toBe('기존 본문 내용');

    // Editor deletes entire body to "" and updates metadata
    const delUpdate = editor.applyLocalContent('')!;
    const metaUpdate = editor.applyLocalMetadata({
      status: '완료',
      assignee: '이간사',
      dueDate: null,
    })!;

    peer.handleRemoteFrame(encodeFrame(TAG_UPDATE, delUpdate));
    peer.handleRemoteFrame(encodeFrame(TAG_UPDATE, metaUpdate));

    expect(peer.getContent()).toBe('');
    expect(peer.getMetadata()).toMatchObject({
      status: '완료',
      assignee: '이간사',
      dueDate: null,
    });
  });

  it('[Medium 17] bounds sessions with LRU eviction, persists state, and destroys Y.Doc on eviction/deactivation', () => {
    const persistedIds: string[] = [];
    const manager = new SyncManager(2);
    manager.switchVault('vault-1');

    const s1 = manager.getOrCreateSession({
      vaultId: 'vault-1',
      noteId: 'doc-1',
      onPersist: () => persistedIds.push('doc-1'),
    });
    s1.bootstrapBrandNewNote('doc 1');
    manager.setActiveNote('vault-1', 'doc-1');

    const s2 = manager.getOrCreateSession({
      vaultId: 'vault-1',
      noteId: 'doc-2',
      onPersist: () => persistedIds.push('doc-2'),
    });
    s2.bootstrapBrandNewNote('doc 2');

    // Touch doc-1 as active, then add doc-3 -> cap is 2, so non-active LRU (doc-2) must be evicted!
    const s3 = manager.getOrCreateSession({
      vaultId: 'vault-1',
      noteId: 'doc-3',
      onPersist: () => persistedIds.push('doc-3'),
    });
    s3.bootstrapBrandNewNote('doc 3');

    expect(manager.sessionCount).toBe(2);
    expect(s1.isDisposed).toBe(false);
    expect(s2.isDisposed).toBe(true);
    expect(manager.getSession('vault-1', 'doc-2')).toBeUndefined();
    expect(manager.getSession('vault-1', 'doc-3')).toBe(s3);
    expect(persistedIds).toContain('doc-2');

    // Switching away from doc-1 via deactivateNote persists and disconnects doc-1 cleanly
    persistedIds.length = 0;
    manager.deactivateNote('vault-1', 'doc-1');
    expect(persistedIds).toContain('doc-1');
    expect(s1.isDisposed).toBe(true);
    expect(manager.getSession('vault-1', 'doc-1')).toBeUndefined();
    expect(manager.sessionCount).toBe(1);
  });
});

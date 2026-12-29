import { vaultAdapter } from '../lib/vaultAdapter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFolderSyncStore as sync } from '../features/sync/folderSyncStore';
import { useTrashAndHistoryStore as history } from '../features/history/trashAndHistoryStore';
import { useTemplateStore as templates } from '../features/templates/templateStore';
import { spaceManifestManager } from '../features/sync/spaceManifest';
import { useNoteStore as notes, registerEditorFlusher } from './noteStore';
import { buildManifestRecord, resolveTargetSpaceForCloudCleanup } from './vaultSyncHelpers';
import { enqueueNoteMutation, registerTitleFlusher } from './noteSaveQueue';

afterEach(() => {
  registerEditorFlusher(null);
  registerTitleFlusher(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Carbon regression', () => {
  it('M08 rejects server errors without enabling an offline account', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', {status: 503}));
    await expect(sync.getState().quickLogin('user@example.com')).rejects.toThrow('503');
    expect(sync.getState().userEmail).toBeFalsy();
  });
  it('H09 isolates anonymous templates and rejects signed-out remote changes', () => {
    const t = templates.getState().createCustomTemplate({name: 'private', content: 'draft'});
    templates.getState().switchAccount('second@example.com');
    templates.getState().reconcileRemoteTemplates([t]);
    expect(templates.getState().customTemplates).toHaveLength(0);
    templates.getState().switchAccount(null);
  });
  it('M09 blocks reader writes and creates an excluded local copy', async () => {
    await notes.getState().initVault('carbon-reader');
    const doc = await notes.getState().createNote('reader','original','team');
    sync.getState().setFolderSyncMode('team','cloud_shared',{role:'reader',spaceId:'shared'});
    await expect(notes.getState().saveNoteContent(doc.id,'edit')).rejects.toThrow();
    const copy = await notes.getState().duplicateNoteAsLocalCopy(doc.id);
    expect(copy?.content).toBe(doc.content);
    expect(sync.getState().isNoteExcluded(copy!.id,notes.getState().vaultId!)).toBe(true);
  });
  it('H05 aborts note switch, deletion and vault switch on pending save failure', async () => {
    await notes.getState().initVault('carbon-failure');
    const other = await notes.getState().createNote('other');
    const current = await notes.getState().createNote('current');
    const id = notes.getState().vaultId;
    registerEditorFlusher(async () => { throw new Error('disk full'); });
    await notes.getState().selectNote(other.id);
    await notes.getState().deleteNote(current.id);
    await notes.getState().initVault('unreachable');
    expect(notes.getState()).toMatchObject({activeNoteId:current.id,vaultId:id});
    expect(notes.getState().conflictMessage).toContain('disk full');
  });
  it('M01 M02 keeps concurrent title and body through final flush into trash', async () => {
    await notes.getState().initVault('carbon-trash');
    const doc = await notes.getState().createNote('first');
    const state = notes.getState();
    await Promise.all([state.saveNoteContent(doc.id,'new body'),state.updateMetadata(doc.id,{title:'new title'})]);
    expect(notes.getState().notes[0]).toMatchObject({content:'new body',title:'new title'});
    registerTitleFlusher(() => state.updateMetadata(doc.id,{title:'final title'},true));
    registerEditorFlusher(() => state.saveNoteContent(doc.id,'final body'));
    await state.deleteNote(doc.id);
    expect(history.getState().getVaultTrash(state.vaultId!)[0]).toMatchObject({title:'final title',content:'final body'});
  });
  it('H08 resolves excluded shared folders and transmits the correct IDs', async () => {
    await notes.getState().initVault('carbon-cleanup');
    const doc = await notes.getState().createNote('cleanup','body','shared');
    const vault = notes.getState().vaultId!;
    sync.getState().setFolderSyncMode('shared','cloud_shared',{role:'editor',spaceId:'team1'});
    sync.getState().setFolderExcluded('shared',true,vault);
    expect(resolveTargetSpaceForCloudCleanup(vault,'shared')).toBe('team1');
    const send = vi.spyOn(spaceManifestManager.getOrCreateSession('team1'),'ensureConnectedAndSendTombstones').mockResolvedValue(true);
    await notes.getState().removeCloudCopiesForFolder('shared');
    expect(send.mock.calls[0][0].notes[0].id).toBe(doc.id);
    expect(notes.getState().notes[0].id).toBe(doc.id);
  });
  it('M12 M13 skips unchanged IDs and redundant timestamp updates', async () => {
    await notes.getState().initVault('carbon-delta');
    const doc = await notes.getState().createNote('note','body','delta');
    const entry = buildManifestRecord(doc);
    sync.getState().setFolderSyncMode('delta','cloud_shared',{role:'editor',spaceId:'delta1'});
    const session = spaceManifestManager.getOrCreateSession('delta1');
    session.upsertEntry(entry);
    session.upsertEntry({...entry,updatedAt:entry.updatedAt+100});
    expect(session.getEntry(doc.id)?.updatedAt).toBe(entry.updatedAt);
    await notes.getState().reconcileSpaceManifest({vaultId:notes.getState().vaultId!,spaceId:'delta1',entries:[{...entry,deletedAt:Date.now()}],changedIds:new Set(['other']),isInitial:false});
    expect(notes.getState().notes[0].id).toBe(doc.id);
  });
  it('H07 reports Yjs persistence errors without creating a replacement', async () => {
    await notes.getState().initVault('carbon-yjs-failure');
    const doc = await notes.getState().createNote('note','first','sync');
    vi.spyOn(vaultAdapter,'saveNote').mockRejectedValueOnce(new Error('disk unavailable'));
    await notes.getState().applyRemoteNoteChange({ vaultId: notes.getState().vaultId!, noteId: doc.id, remoteContent:'changed', remoteMeta:{} });
    expect(notes.getState().conflictMessage).toContain('disk unavailable');
    expect(notes.getState().notes).toEqual([doc]);
  });
  it('H06 ignores a tombstone for an older ID at the same path', async () => {
    await notes.getState().initVault('carbon-tombstone');
    const doc = await notes.getState().createNote('reused','new','shared');
    sync.getState().setFolderSyncMode('shared','cloud_shared',{role:'editor',spaceId:'old'});
    await notes.getState().reconcileSpaceManifest({vaultId:notes.getState().vaultId!,spaceId:'old',entries:[{...buildManifestRecord(doc),id:'previous',deletedAt:Date.now()}],isInitial:false});
    expect(notes.getState().notes).toEqual([doc]);
  });
  it('L02 retries a failed queue without poisoning later writes', async () => {
    await expect(enqueueNoteMutation('n',async () => { throw new Error('disk'); })).rejects.toThrow('disk');
    await expect(enqueueNoteMutation('n',async () => 2)).resolves.toBe(2);
  });
});

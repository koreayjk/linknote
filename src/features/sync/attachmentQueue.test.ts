import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { vaultAdapter as vault } from '../../lib/vaultAdapter';
import { useFolderSyncStore as sync } from './folderSyncStore';
import { getAttachmentHashes, rememberAttachmentHashes, scheduleAttachmentSync } from './attachmentQueue';

afterEach(() => {
  vi.unstubAllGlobals();
  sync.setState({ activeVaultId: null, authToken: '', folders: {} });
});

it('M04 persists binary bytes through reopening, isolates vaults and rejects path collisions', async () => {
  const { info: { vaultId } } = await vault.openVault('binary-storage');
  const bytes = Uint8Array.of(0, 255, 129);
  const asset = await vault.saveAttachment('a/doc.md', '파일 (1).pdf', bytes, vaultId);
  const other = await vault.openVault('binary-storage-2');
  await expect(vault.readAttachmentBytes(asset.relPath, other.info.vaultId)).rejects.toThrow();
  await vault.openVault('binary-storage');
  await expect(vault.restoreAttachment('a/doc.md', asset.relPath, Uint8Array.of(2), vaultId)).rejects.toThrow();
  await expect(vault.restoreAttachment('a/doc.md', 'a/assets/../doc.md', bytes, vaultId)).rejects.toThrow();
  expect(await vault.readAttachmentBytes(asset.relPath, vaultId)).toEqual(bytes);
  expect((await vault.listAttachments('a'))[0].sha256).toEqual(asset.sha256);
});

it('M05 transfers only referenced assets, deduplicates across notes and restores on another device', async () => {
  const bytes = Uint8Array.of(0, 42, 255);
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('attachments')) {
      requests.push(init.method ?? 'GET');
      if (init.method === 'POST') {
        expect(init.body).toEqual(bytes);
        return Response.json({sha256: new Headers(init.headers).get('x-content-sha256')});
      }
      return new Response(bytes);
    }
    return Response.json({});
  });
  const setup = async (path: string) => {
    const { info: { vaultId } } = await vault.openVault(path);
    sync.setState({ activeVaultId: vaultId, authToken: 'test-token' });
    sync.getState().setFolderSyncMode('a','cloud_shared',{ spaceId:'files', role:'editor' });
    return vaultId;
  };
  const v = await setup('files-out');
  const asset = await vault.saveAttachment('a/doc.md','example.pdf',bytes,v);
  await vault.saveAttachment('a/doc.md','other.png',Uint8Array.of(3),v);
  const doc = await vault.createNote({vaultId:v, folderPath:'a', title:'doc', content:'[file](' + asset.markdownLink + ')'});
  const sent = vi.fn();
  sync.getState().setNoteExcluded(doc.id,true,v);
  await scheduleAttachmentSync(v,[doc],sent);
  expect(requests).toEqual([]);
  sync.getState().setNoteExcluded(doc.id,false,v);
  await scheduleAttachmentSync(v,[doc,{...doc,id:'second'}],sent);
  expect(requests).toEqual(['POST']);
  expect(sent).toHaveBeenCalledTimes(2);
  const hashes = getAttachmentHashes(v,doc);
  const other = await setup('files-in');
  rememberAttachmentHashes(other,doc.id,hashes);
  await scheduleAttachmentSync(other,[doc],sent);
  expect(requests).toEqual(['POST','GET']);
  expect(await vault.readAttachmentBytes(asset.relPath,other)).toEqual(bytes);
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { vaultAdapter } from '../../lib/vaultAdapter';
import { useNoteStore } from '../../stores/noteStore';
import {
  buildVaultBackupBundle,
  parseBackupBundleJson,
  restoreVaultBackup,
  uploadBundleToGoogleDrive,
} from './googleDriveBackup';

const note = {
  id: 'a', title: '노트', filePath: '폴더/노트.md', contentHash: 'hash',
  content: '![사진](assets/photo.png)', updatedAt: 12,
};
const bytes = new Uint8Array([0, 1, 255, 128, 48]);
const vaultId = 'backup-test';
const state = { vaultId, notes: [] };
const create = vi.fn(async () => note);
const legacy = {
  version: 1 as const, exportedAt: 100, vaultPath: 'vault', noteCount: 1, notes: [note],
};

beforeEach(() => {
  useNoteStore.setState(state);
  vi.spyOn(vaultAdapter, 'readAttachmentBytes').mockResolvedValue(bytes);
  vi.spyOn(vaultAdapter, 'listAttachments').mockResolvedValue([]);
  vi.spyOn(vaultAdapter, 'restoreAttachment').mockImplementation(async () => {
    throw new Error('unexpected write');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  create.mockClear();
});

it('backs up references once per folder and restores exact binary bytes', async () => {
  const other = { ...note, id: 'b', title: '둘', filePath: '폴더/둘.md' };
  const bundle = await buildVaultBackupBundle('vault', [note, other], true, vaultId);
  expect(vaultAdapter.readAttachmentBytes).toHaveBeenCalledExactlyOnceWith('폴더/assets/photo.png', vaultId);
  vi.mocked(vaultAdapter.restoreAttachment).mockResolvedValue({
    id: 'asset', noteId: null, relPath: '폴더/assets/photo.png', markdownLink: 'assets/photo.png',
    folderPath: '폴더', sha256: 'hash', mimeType: 'image/png', sizeBytes: bytes.length,
    ocrStatus: 'skipped', ocrText: '', updatedAt: 1,
  });
  const parsed = parseBackupBundleJson(JSON.stringify(bundle));
  expect(await restoreVaultBackup(parsed, state, create, vaultId)).toBe(2);
  expect(vaultAdapter.restoreAttachment).toHaveBeenCalledExactlyOnceWith(
    other.filePath, '폴더/assets/photo.png', bytes, vaultId
  );
  expect(create).toHaveBeenCalledWith(note.title, note.content, '폴더');
});

it('omits originals when disabled in the Drive upload and preserves links', async () => {
  const bundle = await buildVaultBackupBundle('vault', [note], false, vaultId);
  expect(vaultAdapter.readAttachmentBytes).not.toHaveBeenCalled();
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: '1', name: 'x' }));
  vi.stubGlobal('fetch', fetchMock);
  await uploadBundleToGoogleDrive('token', bundle);
  const body = fetchMock.mock.calls[0][1]?.body;
  expect(body).toContain('"attachments":[]');
  expect(body).toContain(note.content);
});

it('checks every note and rejects unsafe paths or duplicates before creating notes', async () => {
  for (const invalid of [null, note, { ...note, id: 'b', filePath: '../bad.md' },
    { ...note, id: 'b', filePath: 'b.md', content: 4 }, { ...note, id: 'b', filePath: 'b.md', updatedAt: -1 }]) {
    const raw = JSON.stringify({ ...legacy, noteCount: 2, notes: [note, invalid] });
    expect(() => parseBackupBundleJson(raw)).toThrow();
  }
  await expect(restoreVaultBackup({ ...legacy, noteCount: 0 }, state, create, vaultId)).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});

it('checks note and attachment integrity before writing anything', async () => {
  const bundle = await buildVaultBackupBundle('vault', [note], true, vaultId);
  if (bundle.version !== 2) throw new Error('expected v2');
  bundle.attachments[0].base64 = 'AAAAAAA=';
  await expect(restoreVaultBackup(bundle, state, create, vaultId)).rejects.toThrow('첨부파일 무결성');
  bundle.notes[0].content += 'tampered';
  await expect(restoreVaultBackup(bundle, state, create, vaultId)).rejects.toThrow('노트 무결성');
  expect(vaultAdapter.restoreAttachment).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it('restores legacy backups, skips identical notes and preserves changed versions', async () => {
  const bundle = parseBackupBundleJson(JSON.stringify(legacy));
  const target = { vaultId, notes: [note] };
  expect(await restoreVaultBackup(bundle, target, create, vaultId)).toBe(0);
  bundle.notes[0].content = 'different';
  expect(await restoreVaultBackup(bundle, target, create, vaultId)).toBe(1);
  expect(create).toHaveBeenCalledExactlyOnceWith(note.title, 'different', '폴더');
});

import { afterEach, expect, it, vi } from 'vitest';
import { vaultAdapter as vault, SaveConflictError, StorageWriteError } from './vaultAdapter';
import { getActiveBrowserDirKey, pickBrowserDirectory } from './browserFsVault';

afterEach(() => vi.unstubAllGlobals());

function folder() {
  const files = new Map<string, string>();
  const dir = {
    name: 'Notes',
    corrupt: false,
    getDirectoryHandle: vi.fn(),
    isSameEntry: async (other: unknown) => other === dir,
    async *entries(): AsyncGenerator<never> {},
    getFileHandle: async (name: string, options?: { create?: boolean }) => {
      if (!files.has(name) && !options?.create) throw new DOMException(name, 'NotFoundError');
      return {
        getFile: async () => ({ text: async () => files.get(name) }),
        createWritable: async () => ({
          write: async (text: string) => files.set(name, dir.corrupt ? '' : text),
          close: async () => {},
        }),
      };
    },
    removeEntry: async (name: string) => files.delete(name),
  };
  return { files, dir, async pick() {
    vi.stubGlobal('window', { showDirectoryPicker: async () => dir });
    return (await pickBrowserDirectory())!;
  }};
}

it('keeps writes bound to the original vault while picking another folder of the same name', async () => {
  const a = folder();
  const b = folder();
  const key = await a.pick();
  const first = await vault.openVault(key);
  const other = await b.pick();
  expect(other).not.toBe(key);
  expect(getActiveBrowserDirKey()).toBe(key);
  await Promise.all(['one', 'two'].map(title => vault.createNote({ title })));
  expect(await vault.listNoteMetadata()).toHaveLength(2);
  expect(a.files.has('one.md')).toBe(true);
  expect(b.files.has('one.md')).toBe(false);
  expect((await vault.openVault(other)).info.vaultId).not.toBe(first.info.vaultId);
  expect(await a.pick()).toBe(key);
});

it('preserves the source and index on a failed destination verification', async () => {
  const a = folder();
  await vault.openVault(await a.pick());
  const original = await vault.createNote({ title: 'source' });
  a.dir.corrupt = true;
  await expect(vault.renameNote('source.md', 'new')).rejects.toThrow('검증');
  expect(a.files.has('source.md')).toBe(true);
  expect(await vault.readNote('source.md')).toEqual(original);
});

it('keeps the original when moving into an occupied destination outside the snapshot', async () => {
  const source = folder();
  const target = folder();
  source.dir.getDirectoryHandle.mockResolvedValue(target.dir);
  await vault.openVault(await source.pick());
  await vault.createNote({ title: 'original' });
  target.files.set('original.md', 'external');
  await expect(vault.moveNote('original.md', 'archive')).rejects.toThrow('이미 존재');
  expect(target.files.get('original.md')).toBe('external');
  expect(source.files.has('original.md')).toBe(true);
});

it('reports storage failure and keeps the previous snapshot', async () => {
  const storage = new Map<string, string>();
  const setItem = vi.fn((k: string, v: string) => storage.set(k, v));
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k), setItem });
  await vault.openVault('quota-test');
  setItem.mockImplementationOnce(() => { throw new Error('quota'); });
  await expect(vault.createNote({ title: 'x' })).rejects.toBeInstanceOf(StorageWriteError);
  expect(await vault.listNoteMetadata()).toHaveLength(0);
});

it('resolves name collisions without replacing an unrelated ID and rejects stale writes', async () => {
  await vault.openVault('sync-test');
  const local = await vault.createNote({ title: 'same' });
  const remote = { id: 'remote', filePath: local.filePath, title: 'same', content: 'remote',
    status: '대기' as const, dueDate: null, assignee: null, tags: [], updatedAt: 123 };
  const created = await vault.upsertSyncedNote(remote);
  expect(created.filePath).not.toBe(local.filePath);
  expect((await vault.upsertSyncedNote(remote)).filePath).toBe(created.filePath);
  expect(await vault.readNote(local.filePath)).toEqual(local);
  await expect(vault.upsertSyncedNote({ ...remote, expectedHash: 'stale' })).rejects.toBeInstanceOf(SaveConflictError);
  expect(await vault.listNoteMetadata()).toHaveLength(2);
});

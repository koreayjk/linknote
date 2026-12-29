/**
 * Browser File System Access API bridge (Chrome / Edge / Arc / Brave).
 * Allows selecting a real macOS/Windows folder (Desktop, Documents, iCloud Drive,
 * Google Drive, OneDrive, etc.) right from the web preview and reading/writing .md files.
 */

interface FsWritableStream {
  write: (data: string | Blob | ArrayBuffer) => Promise<void>;
  close: () => Promise<void>;
}

interface FsFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<FsWritableStream>;
}

interface FsDirectoryHandle {
  kind: 'directory';
  name: string;
  isSameEntry?: (other: FsDirectoryHandle) => Promise<boolean>;
  entries: () => AsyncIterableIterator<[string, FsFileHandle | FsDirectoryHandle]>;
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<FsDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FsFileHandle>;
  removeEntry: (name: string, options?: { recursive?: boolean }) => Promise<void>;
}

type ShowDirectoryPickerFn = (options?: {
  mode?: 'read' | 'readwrite';
}) => Promise<FsDirectoryHandle>;

const VAULT_MARKER_FILE = '.linknote-vault-id';
const handlesByPath = new Map<string, FsDirectoryHandle>();
const vaultUuidByPath = new Map<string, string>();
let activePathKey: string | null = null;

export class BrowserFsWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserFsWriteError';
  }
}

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: ShowDirectoryPickerFn })
      .showDirectoryPicker === 'function'
  );
}

async function readOrCreateDirectoryVaultUuid(dir: FsDirectoryHandle): Promise<string> {
  try {
    const existing = await dir.getFileHandle(VAULT_MARKER_FILE, { create: false });
    const text = (await (await existing.getFile()).text()).trim();
    if (text && /^[a-zA-Z0-9_-]{8,64}$/.test(text)) {
      return text;
    }
    throw new BrowserFsWriteError("Vault 식별자 파일을 확인하세요.");
  } catch (err) {
    if (!(err instanceof DOMException && err.name === "NotFoundError")) throw err;
  }

  const generated = `bfsv-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  try {
    const marker = await dir.getFileHandle(VAULT_MARKER_FILE, { create: true });
    const writable = await marker.createWritable();
    await writable.write(generated);
    await writable.close();
  } catch {
    // Read-only directory fallback: keep generated in-memory UUID
  }
  return generated;
}

/**
 * H-12 Fix:
 * - Deduplicates identical directory handles via `isSameEntry()` and `.linknote-vault-id`.
 * - Disambiguates two distinct directories that share the same folder basename.
 * - Does NOT mutate `activePathKey` prematurely before `initVault` flushes pending edits!
 */
export async function pickBrowserDirectory(): Promise<string | null> {
  if (!isFileSystemAccessSupported()) return null;
  try {
    const picker = (window as unknown as { showDirectoryPicker: ShowDirectoryPickerFn })
      .showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite' });

    for (const [existingKey, existingHandle] of handlesByPath.entries()) {
      if (typeof existingHandle.isSameEntry === 'function') {
        try {
          if (await existingHandle.isSameEntry(handle)) {
            return existingKey;
          }
        } catch {
          // ignore
        }
      }
    }

    const dirUuid = await readOrCreateDirectoryVaultUuid(handle);
    // A copied marker must never rebind an active handle to another directory.
    if ([...vaultUuidByPath.values()].includes(dirUuid)) {
      throw new BrowserFsWriteError('다른 폴더와 Vault 식별자가 중복됩니다.');
    }

    const baseKey = `로컬 폴더/${handle.name}`;
    let virtualPath = baseKey;
    let suffix = 2;
    while (handlesByPath.has(virtualPath)) virtualPath = `${baseKey} (${suffix++})`;

    handlesByPath.set(virtualPath, handle);
    vaultUuidByPath.set(virtualPath, dirUuid);
    return virtualPath;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return null;
    }
    throw err;
  }
}

export function getBrowserVaultIdForPath(rootPath: string): string | null {
  return vaultUuidByPath.get(rootPath) ?? null;
}

export function setActiveBrowserDirPath(rootPath: string): boolean {
  if (handlesByPath.has(rootPath)) {
    activePathKey = rootPath;
    return true;
  }
  activePathKey = null;
  return false;
}

export function hasActiveBrowserDir(targetPathKey?: string | null): boolean {
  const key = targetPathKey ?? activePathKey;
  return key !== null && handlesByPath.has(key);
}

export function getActiveBrowserDirKey(): string | null {
  return activePathKey;
}

export interface BrowserMdFile {
  filePath: string;
  title: string;
  rawContent: string;
  updatedAt: number;
}

const SKIP_DIRS = new Set(['.git', '.trash', 'node_modules', '.obsidian', 'assets']);

async function walkDirectory(
  dir: FsDirectoryHandle,
  prefix: string,
  out: BrowserMdFile[]
): Promise<void> {
  for await (const [name, entry] of dir.entries()) {
    if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    if (entry.kind === 'directory') {
      await walkDirectory(entry, rel, out);
    } else if (entry.kind === 'file' && name.toLowerCase().endsWith('.md')) {
      const file = await entry.getFile();
      const rawContent = await file.text();
      const title = name.replace(/\.md$/i, '');
      out.push({
        filePath: rel,
        title,
        rawContent,
        updatedAt: file.lastModified || Date.now(),
      });
    }
  }
}

export async function readAllMarkdownFromActiveBrowserDir(
  targetPathKey?: string | null
): Promise<BrowserMdFile[] | null> {
  const key = targetPathKey ?? activePathKey;
  if (!key) return null;
  const root = handlesByPath.get(key);
  if (!root) return null;
  const files: BrowserMdFile[] = [];
  await walkDirectory(root, '', files);
  return files;
}

async function resolveParentDir(
  root: FsDirectoryHandle,
  relPath: string,
  create: boolean
): Promise<{ dir: FsDirectoryHandle; fileName: string } | null> {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  const fileName = parts[parts.length - 1];
  let current = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    current = await current.getDirectoryHandle(parts[i], { create });
  }
  return { dir: current, fileName };
}

/**
 * H-04 & H-11 Fix: Writes Markdown to the bound browser directory handle AND reads it back
 * to verify exact persistence on disk. Throws `BrowserFsWriteError` if writing or verification
 * fails when a browser directory is active.
 */
export async function writeMarkdownToActiveBrowserDir(
  relPath: string,
  content: string,
  targetPathKey?: string | null,
  expected?: string | null
): Promise<boolean> {
  const key = targetPathKey ?? activePathKey;
  if (!key) return false;
  const root = handlesByPath.get(key);
  if (!root) return false;

  try {
    const resolved = await resolveParentDir(root, relPath, true);
    if (!resolved) {
      throw new BrowserFsWriteError(`폴더 경로를 생성할 수 없습니다: ${relPath}`);
    }
    if (expected === null) {
      try {
        await resolved.dir.getFileHandle(resolved.fileName);
        throw new BrowserFsWriteError(`이미 존재하는 파일입니다: ${relPath}`);
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'NotFoundError')) throw err;
      }
    }
    const fileHandle = await resolved.dir.getFileHandle(resolved.fileName, { create: typeof expected !== 'string' });
    if (typeof expected === 'string' && (await (await fileHandle.getFile()).text()) !== expected) {
      throw new BrowserFsWriteError(`외부에서 변경된 파일입니다. 폴더를 다시 열어 주세요: ${relPath}`);
    }
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();

    const verifiedText = await (await fileHandle.getFile()).text();
    if (verifiedText !== content) {
      throw new BrowserFsWriteError(`디스크 저장 검증에 실패했습니다: ${relPath}`);
    }
    return true;
  } catch (err) {
    if (err instanceof BrowserFsWriteError) throw err;
    throw new BrowserFsWriteError(
      `로컬 폴더 파일 저장 실패 (${relPath}): ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export async function deleteMarkdownFromActiveBrowserDir(
  relPath: string,
  targetPathKey?: string | null,
  expected?: string
): Promise<boolean> {
  const key = targetPathKey ?? activePathKey;
  if (!key) return false;
  const root = handlesByPath.get(key);
  if (!root) return false;
  try {
    const resolved = await resolveParentDir(root, relPath, false);
    if (!resolved) throw new BrowserFsWriteError('잘못된 파일 경로입니다.');
    if (expected !== undefined) {
      const handle = await resolved.dir.getFileHandle(resolved.fileName);
      if ((await (await handle.getFile()).text()) !== expected) {
        throw new BrowserFsWriteError(`외부에서 변경된 파일입니다: ${relPath}`);
      }
    }
    await resolved.dir.removeEntry(resolved.fileName);
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotFoundError') {
      return true;
    }
    throw new BrowserFsWriteError(
      `로컬 폴더 파일 삭제 실패 (${relPath}): ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

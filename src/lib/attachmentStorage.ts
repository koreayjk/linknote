import type { AttachmentRecord } from '../types';

export async function attachmentDigest(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice());
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function assetBasename(path: string): string {
  const parts = path.split('/');
  if (parts[parts.length - 2] !== 'assets' || parts.some(p => !p || p === '.' || p === '..' || /[\\:\x00-\x1f]/.test(p))) {
    throw new Error('잘못된 첨부파일 경로입니다.');
  }
  return parts[parts.length - 1];
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('linknote-attachments', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('bytes');
      request.result.createObjectStore('records').createIndex('vault', 'vault');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function storeAsset(vault: string, record: AttachmentRecord, bytes: Uint8Array) {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['bytes', 'records'], 'readwrite');
      const metadata = tx.objectStore('records');
      const key = [vault, record.relPath];
      const existing = metadata.get(key);
      existing.onsuccess = () => {
        if (existing.result && existing.result.record.sha256 !== record.sha256) {
          tx.abort();
          return;
        }
        tx.objectStore('bytes').put(bytes, key);
        metadata.put({ vault, record }, key);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('동일 경로에 다른 첨부파일이 있습니다.'));
    });
  } finally {
    db.close();
  }
}

export async function readAsset(vault: string, path: string): Promise<Uint8Array> {
  const db = await openDb();
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      const request = db.transaction('bytes').objectStore('bytes').get([vault, path]);
      request.onsuccess = () => request.result ? resolve(request.result) : reject(new Error(`첨부파일 없음: ${path}`));
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function listAssets(vault: string): Promise<AttachmentRecord[]> {
  const db = await openDb();
  try {
    return await new Promise<AttachmentRecord[]>((resolve, reject) => {
      const request = db.transaction('records').objectStore('records').index('vault').getAll(vault);
      request.onsuccess = () => resolve(request.result.map(row => row.record));
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

import { deriveFolderPath } from '../database/frontmatterProps';
import type { AttachmentRecord, FolderSyncConfig, NoteDocument } from '../../types';

const ASSET_REF_REGEX = /(?:!\[[^\]]*\]|\[[^\]]*\])\((?:\.\/)?(assets\/[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)|!\[\[(?:\.\/)?(assets\/[^\]|\n]+)(?:\|[^\]]*)?\]\]/g;

/**
 * Extracts folder-relative attachment paths (e.g. `assets/poster-1234abcd.png`)
 * actually referenced in a note's Markdown.
 */
export function extractReferencedAssets(markdown: string): string[] {
  const found = new Set<string>();
  ASSET_REF_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ASSET_REF_REGEX.exec(markdown)) !== null) {
    const rel = (match[1] ?? match[2] ?? '').trim();
    if (rel) {
      try {
        const decoded = decodeURI(rel);
        if (/^assets\/[^/\\]+$/.test(decoded)) found.add(decoded);
      } catch { /* Ignore malformed URI escapes. */ }
    }
  }
  return Array.from(found);
}

/**
 * Invariant #2:
 * - local_only folders NEVER upload/sync attachments.
 * - Synced folders upload ONLY attachments whose relative path is referenced
 *   by notes inside that folder, deduplicated by SHA-256.
 */
export function planAttachmentSync(
  folderConfig: FolderSyncConfig,
  notesInFolder: Pick<NoteDocument, 'filePath' | 'content'>[],
  localAssets: AttachmentRecord[]
): AttachmentRecord[] {
  if (folderConfig.syncMode === 'local_only') {
    return [];
  }

  const referencedPaths = new Set<string>();

  for (const note of notesInFolder) {
    const folder = deriveFolderPath(note.filePath);
    if (folder !== folderConfig.folderPath &&
        (!folderConfig.folderPath || !folder.startsWith(folderConfig.folderPath + '/'))) continue;
    for (const assetLink of extractReferencedAssets(note.content)) {
      const fullRel = folder ? `${folder}/${assetLink}` : assetLink;
      referencedPaths.add(fullRel);
    }
  }

  const seenSha = new Set<string>();
  const planned: AttachmentRecord[] = [];
  for (const asset of localAssets) {
    if (!referencedPaths.has(asset.relPath)) {
      continue;
    }
    if (seenSha.has(asset.sha256)) continue;
    seenSha.add(asset.sha256);
    planned.push(asset);
  }

  return planned;
}

export async function uploadAttachmentIfNeeded(params: {
  serverUrl: string;
  spaceId: string;
  folderId: string;
  token: string;
  sha256: string;
  mimeType: string;
  bytes: Uint8Array;
}): Promise<{ key: string; sha256: string; deduplicated: boolean }> {
  const base = params.serverUrl.trim().replace(/\/+$/, '');
  const url = `${base}/spaces/${encodeURIComponent(
    params.spaceId
  )}/attachments?folderId=${encodeURIComponent(params.folderId)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': params.mimeType,
      'x-content-sha256': params.sha256,
    },
    body: params.bytes as unknown as BodyInit,
  });

  if (!res.ok) {
    throw new Error(`첨부파일 업로드 실패 (${res.status})`);
  }
  return (await res.json()) as {
    key: string;
    sha256: string;
    deduplicated: boolean;
  };
}

export async function downloadAttachment(params: {
  serverUrl: string;
  spaceId: string;
  token: string;
  sha256: string;
}): Promise<Uint8Array> {
  const base = params.serverUrl.trim().replace(/\/+$/, '');
  const url = `${base}/spaces/${encodeURIComponent(
    params.spaceId
  )}/attachments/${encodeURIComponent(params.sha256)}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${params.token}` },
  });
  if (!res.ok) {
    throw new Error(`첨부파일 다운로드 실패 (${res.status})`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

import { vaultAdapter } from '../../lib/vaultAdapter';
import { useNoteStore } from '../../stores/noteStore';
import { applyFrontmatterProps, deriveFolderPath, NOTE_STATUSES, type FrontmatterProps } from '../database/frontmatterProps';
import { extractReferencedAssets } from '../sync/attachmentSync';
import { useFolderSyncStore } from '../sync/folderSyncStore';
import type { NoteDocument } from '../../types';

const BACKUP_CONFIG_KEY = 'linknote_gdrive_backup_v1';

export interface GoogleDriveBackupConfig {
  enabled: boolean;
  includeAttachments: boolean;
  googleClientId: string;
  accessToken: string | null;
  lastBackupAt: number | null;
  lastBackupNoteCount: number;
}

interface BackupAttachment {
  relPath: string;
  sizeBytes: number;
  sha256: string;
  base64: string;
}

interface BackupNotes {
  exportedAt: number;
  vaultPath: string;
  noteCount: number;
  notes: Array<{
    id: string;
    title: string;
    filePath: string;
    content: string;
    updatedAt: number;
    properties?: FrontmatterProps;
    localOnly?: boolean;
  }>;
}

export type VaultBackupBundle = BackupNotes & (
  | { version: 1 }
  | { version: 2; includeAttachments: boolean; attachments: BackupAttachment[]; notesSha256: string }
);

export function loadBackupConfig(): GoogleDriveBackupConfig {
  if (typeof localStorage === 'undefined') {
    return {
      enabled: false,
      includeAttachments: true,
      googleClientId: '',
      accessToken: null,
      lastBackupAt: null,
      lastBackupNoteCount: 0,
    };
  }
  try {
    const raw = localStorage.getItem(BACKUP_CONFIG_KEY);
    if (!raw) throw new Error('empty');
    const parsed = JSON.parse(raw) as Partial<GoogleDriveBackupConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      includeAttachments: parsed.includeAttachments ?? true,
      googleClientId: parsed.googleClientId ?? '',
      accessToken: null, // Never persist OAuth access token in localStorage
      lastBackupAt: parsed.lastBackupAt ?? null,
      lastBackupNoteCount: parsed.lastBackupNoteCount ?? 0,
    };
  } catch {
    return {
      enabled: false,
      includeAttachments: true,
      googleClientId: '',
      accessToken: null,
      lastBackupAt: null,
      lastBackupNoteCount: 0,
    };
  }
}

export function saveBackupConfig(config: GoogleDriveBackupConfig): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const { accessToken: _omit, ...safe } = config;
    void _omit;
    localStorage.setItem(BACKUP_CONFIG_KEY, JSON.stringify(safe));
  } catch {
    // Ignore storage errors
  }
}

function check(condition: unknown, message = '올바른 LinkNote 백업 파일이 아닙니다.'): asserts condition {
  if (!condition) throw new Error(message);
}

function safePath(value: unknown): value is string {
  return typeof value === 'string' && !/[\\:\x00-\x1f]/.test(value) &&
    value.split('/').every(part => !!part.trim() && part !== '.' && part !== '..');
}

function referencedFiles(notes: BackupNotes['notes']) {
  const refs = new Map<string, string>();
  for (const note of notes) {
    const folder = deriveFolderPath(note.filePath);
    for (const link of extractReferencedAssets(note.content)) {
      const path = folder ? `${folder}/${link}` : link;
      check(safePath(path) && link.split('/').length === 2, `첨부파일 경로 오류 · ${path}`);
      refs.set(path, note.filePath);
    }
  }
  return refs;
}

async function digest(bytes: Uint8Array): Promise<string> {
  const sha = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(sha), b => b.toString(16).padStart(2, '0')).join('');
}

function encode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(binary);
}

function hashNotes(notes: BackupNotes['notes']) {
  return digest(new TextEncoder().encode(JSON.stringify(notes)));
}

export async function buildVaultBackupBundle(
  vaultPath: string,
  notes: NoteDocument[],
  includeAttachments: boolean,
  vaultId: string
): Promise<VaultBackupBundle> {
  const state = useNoteStore.getState();
  const metadata = new Map((state.vaultId === vaultId ? state.metadataRecords : [])
    .map(m => [m.noteId, m]));
  const sync = useFolderSyncStore.getState();
  const snapshot = notes.map(({ id, title, filePath, content, updatedAt }) => {
    const m = metadata.get(id);
    const properties = m && {
      status: m.status, dueDate: m.dueDate, assignee: m.assignee, tags: [...m.tags],
    };
    const localOnly = sync.isNoteExcluded(id, vaultId) ||
      sync.getFolderConfig(deriveFolderPath(filePath), vaultId).excluded === true;
    return { id, title, filePath, content, updatedAt, properties, localOnly };
  });
  const attachments: BackupAttachment[] = [];
  if (includeAttachments) {
    for (const relPath of referencedFiles(snapshot).keys()) {
      const bytes = await vaultAdapter.readAttachmentBytes(relPath, vaultId);
      attachments.push({ relPath, sizeBytes: bytes.length, sha256: await digest(bytes), base64: encode(bytes) });
    }
  }
  const bundle: VaultBackupBundle = {
    version: 2,
    exportedAt: Date.now(),
    vaultPath,
    noteCount: snapshot.length,
    notes: snapshot,
    notesSha256: await hashNotes(snapshot),
    includeAttachments,
    attachments,
  };
  validateBundle(bundle);
  return bundle;
}

export function downloadBackupBundleFile(bundle: VaultBackupBundle): void {
  const json = JSON.stringify(bundle, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const stamp = new Date(bundle.exportedAt).toISOString().slice(0, 10);
  const a = document.createElement('a');
  a.href = url;
  a.download = `linknote-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function validTime(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
}

function validateBundle(data: unknown): asserts data is VaultBackupBundle {
  check(data && typeof data === 'object');
  const bundle = data as VaultBackupBundle;
  check((bundle.version === 1 || bundle.version === 2) && validTime(bundle.exportedAt) &&
    typeof bundle.vaultPath === 'string' && Array.isArray(bundle.notes) &&
    bundle.noteCount === bundle.notes.length);
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const [index, note] of bundle.notes.entries()) {
    check(note && typeof note.id === 'string' && note.id.trim() && !ids.has(note.id) &&
      typeof note.title === 'string' && note.title.trim() && !/[\r\n\0]/.test(note.title) &&
      safePath(note.filePath) && /\.md$/i.test(note.filePath) && !paths.has(note.filePath) &&
      typeof note.content === 'string' && validTime(note.updatedAt),
      `${index + 1}번째 노트의 필드 또는 중복 경로를 확인해 주세요.`);
    check(note.localOnly === undefined || typeof note.localOnly === 'boolean');
    if (note.properties !== undefined) {
      const m = note.properties;
      const scalar = (s: unknown) => typeof s === 'string' && !/[\r\n\0]/.test(s);
      check(m && NOTE_STATUSES.includes(m.status) &&
        (m.dueDate === null || scalar(m.dueDate)) &&
        (m.assignee === null || scalar(m.assignee)) &&
        Array.isArray(m.tags) && m.tags.every(scalar), '노트 속성이 잘못되었습니다.');
    }
    ids.add(note.id);
    paths.add(note.filePath);
  }
  if (bundle.version === 1) {
    check(!('attachments' in bundle) && !('notesSha256' in bundle));
    return;
  }
  check(typeof bundle.includeAttachments === 'boolean' && Array.isArray(bundle.attachments) &&
    typeof bundle.notesSha256 === 'string' && /^[a-f0-9]{64}$/.test(bundle.notesSha256));
  const remaining = bundle.includeAttachments ? referencedFiles(bundle.notes) : new Map();
  for (const asset of bundle.attachments) {
    check(asset && safePath(asset.relPath) && remaining.delete(asset.relPath) &&
      Number.isSafeInteger(asset.sizeBytes) && asset.sizeBytes >= 0 &&
      typeof asset.base64 === 'string' && asset.base64.length === Math.ceil(asset.sizeBytes / 3) * 4 &&
      typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/.test(asset.sha256), '첨부파일 목록이 잘못되었습니다.');
  }
  check(!remaining.size, '백업에 첨부파일이 누락되었습니다.');
}

export function parseBackupBundleJson(raw: string): VaultBackupBundle {
  const parsed: unknown = JSON.parse(raw);
  validateBundle(parsed);
  return parsed;
}

type RestoreState = Pick<ReturnType<typeof useNoteStore.getState>, 'vaultId' | 'notes' | 'createNote'>;

export async function restoreVaultBackup(
  bundle: VaultBackupBundle,
  state: Pick<RestoreState, 'vaultId' | 'notes'>,
  createNote: RestoreState['createNote'],
  vaultId: string | null
): Promise<number> {
  check(vaultId && state.vaultId === vaultId, '복원 대상 Vault가 변경되었습니다.');
  const guard = () => check(useNoteStore.getState().vaultId === vaultId, '복원 대상 Vault가 변경되었습니다.');
  guard();
  validateBundle(bundle);
  const files: { relPath: string; owner: string; bytes: Uint8Array }[] = [];
  if (bundle.version === 2) {
    check(await hashNotes(bundle.notes) === bundle.notesSha256, '백업 노트 무결성 검증 실패');
    if (bundle.includeAttachments) {
      const refs = referencedFiles(bundle.notes);
      const existing = new Map((await vaultAdapter.listAttachments()).map(a => [a.relPath, a]));
      for (const asset of bundle.attachments) {
        const { relPath, sha256, sizeBytes, base64 } = asset;
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
        check(bytes.length === sizeBytes && await digest(bytes) === sha256,
          `첨부파일 무결성 검증 실패 · ${relPath}`);
        const local = existing.get(relPath);
        check(!local || local.sha256 === sha256, `다른 첨부파일이 이미 있습니다 · ${relPath}`);
        files.push({ relPath, owner: refs.get(relPath)!, bytes });
      }
    }
  }

  // Match each existing document at most once. Different contents are retained
  // as new notes using the adapter's non-overwriting filename allocator.
  const available = new Set(state.notes);
  const metadata = new Map(useNoteStore.getState().metadataRecords.map(m => [m.noteId, m]));
  const byTitle = new Map<string, NoteDocument[]>();
  const copies = new Map<string, NoteDocument[]>();
  const paths = new Set<string>();
  function index(map: Map<string, NoteDocument[]>, key: string, doc: NoteDocument) {
    const group = map.get(key) ?? [];
    group.push(doc);
    map.set(key, group);
  }
  for (const doc of state.notes) {
    const folder = deriveFolderPath(doc.filePath);
    paths.add(doc.filePath.toLowerCase());
    index(byTitle, JSON.stringify([folder, doc.title]), doc);
    const base = doc.title.replace(/ (?:[2-9]|[1-9]\d+)$/, '');
    if (base !== doc.title) index(copies, JSON.stringify([folder, base]), doc);
  }
  const plan = bundle.notes.filter(note => {
    const folder = deriveFolderPath(note.filePath);
    const cfg = useFolderSyncStore.getState().getFolderConfig(folder, vaultId);
    check(cfg.syncMode === 'local_only' || cfg.role !== 'reader', `읽기 전용 폴더입니다 · ${folder || '루트'}`);
    const key = JSON.stringify([folder, note.title]);
    const matches = (doc: NoteDocument, content: string) => {
      if (!available.has(doc) || doc.content !== content) return false;
      if (note.localOnly && !cfg.excluded &&
          !useFolderSyncStore.getState().isNoteExcluded(doc.id, vaultId)) return false;
      const m = metadata.get(doc.id);
      const p = note.properties;
      return !p || (m && m.status === p.status && m.dueDate === p.dueDate &&
        m.assignee === p.assignee && JSON.stringify(m.tags) === JSON.stringify(p.tags));
    };
    let existing = byTitle.get(key)?.find(doc => matches(doc, note.content));
    // The create command suffixes both the title and a matching first heading
    // when the original path is occupied. Recognize that copy on a retry.
    if (!existing && (byTitle.has(key) || paths.has(note.filePath.toLowerCase()))) {
      existing = copies.get(key)?.find(doc => {
        const body = note.content.startsWith('# ' + note.title)
          ? '# ' + doc.title + note.content.slice(note.title.length + 2) : note.content;
        return matches(doc, body);
      });
    }
    if (existing) available.delete(existing);
    return !existing;
  });

  let completed = 0;
  let fileCount = 0;
  try {
    for (const file of files) {
      guard();
      await vaultAdapter.restoreAttachment(file.owner, file.relPath, file.bytes, vaultId);
      fileCount++;
    }
    for (const note of plan) {
      guard();
      const content = note.properties
        ? applyFrontmatterProps(note.content, note.properties) : note.content;
      const folder = deriveFolderPath(note.filePath) || null;
      if (note.localOnly) await createNote(note.title, content, folder, true);
      else await createNote(note.title, content, folder);
      completed++;
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`복원 중단 · 첨부 ${fileCount}/${files.length}건, 노트 ${completed}/${plan.length}건 처리됨. ${reason}`);
  }
  return completed;
}

/**
 * Uploads the plaintext JSON Vault backup directly to the user's own
 * Google Drive using Drive REST API v3 (scope: https://www.googleapis.com/auth/drive.file).
 */
export async function uploadBundleToGoogleDrive(
  accessToken: string,
  bundle: VaultBackupBundle
): Promise<{ fileId: string; name: string }> {
  const fileName = `LinkNote_Backup_${new Date(bundle.exportedAt).toISOString().slice(0, 10)}.json`;
  const metadata = {
    name: fileName,
    mimeType: 'application/json',
  };
  const boundary = 'linknote_backup_boundary';
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${JSON.stringify(bundle)}\r\n` +
    `--${boundary}--`;

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  if (!res.ok) {
    throw new Error(`Google Drive 업로드 실패 (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { id: string; name: string };
  return { fileId: data.id, name: data.name };
}

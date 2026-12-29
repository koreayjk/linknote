import { create } from 'zustand';
import { deriveFolderPath, type FrontmatterProps } from '../database/frontmatterProps';
import type { NoteDocument } from '../../types';

const TRASH_STORAGE_KEY = 'linknote_trash_v1';
const HISTORY_STORAGE_KEY = 'linknote_version_history_v1';
export const MAX_TRASH_ITEMS_PER_VAULT = 100;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_VERSIONS_PER_NOTE = 25;
const AUTO_SNAPSHOT_INTERVAL_MS = 60_000;

export interface TrashedNote {
  id: string;
  vaultId: string;
  originalNoteId: string;
  localOnly?: boolean;
  properties?: FrontmatterProps;
  title: string;
  filePath: string;
  folderPath: string;
  content: string;
  deletedAt: number;
}

export interface NoteVersionSnapshot {
  id: string;
  vaultId: string;
  noteId: string;
  title: string;
  content: string;
  savedAt: number;
  reason: 'auto' | 'manual' | 'before-restore';
}

function loadJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson<T>(key: string, value: T, required = false): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    if (required) {
      throw new Error('휴지통을 저장할 수 없습니다. 기기 저장 공간을 확인해 주세요.');
    }
    // An optional snapshot must not block saving the original.
  }
}

export function pruneExpiredTrash(items: TrashedNote[]): TrashedNote[] {
  const cutoff = Date.now() - THIRTY_DAYS_MS;
  const counts = new Map<string, number>();
  // moveToTrash prepends new entries, preserving order for equal timestamps.
  return items.filter((item) => {
    const count = counts.get(item.vaultId) ?? 0;
    if (item.deletedAt < cutoff || count >= MAX_TRASH_ITEMS_PER_VAULT) return false;
    counts.set(item.vaultId, count + 1);
    return true;
  });
}

interface TrashAndHistoryState {
  trash: TrashedNote[];
  versions: Record<string, NoteVersionSnapshot[]>;
  moveToTrash: (vaultId: string, note: NoteDocument, localOnly?: boolean, properties?: FrontmatterProps) => TrashedNote;
  removeFromTrash: (trashId: string) => void;
  emptyTrash: (vaultId: string) => void;
  getVaultTrash: (vaultId: string) => TrashedNote[];
  recordVersion: (
    vaultId: string,
    note: NoteDocument,
    reason?: 'auto' | 'manual' | 'before-restore'
  ) => NoteVersionSnapshot | null;
  getNoteVersions: (vaultId: string, noteId: string) => NoteVersionSnapshot[];
}

export const useTrashAndHistoryStore = create<TrashAndHistoryState>((set, get) => ({
  trash: pruneExpiredTrash(loadJson<TrashedNote[]>(TRASH_STORAGE_KEY, [])),
  versions: loadJson<Record<string, NoteVersionSnapshot[]>>(HISTORY_STORAGE_KEY, {}),

  moveToTrash: (vaultId, note, localOnly = false, properties) => {
    const entry: TrashedNote = {
      id: `trash-${crypto.randomUUID()}`,
      vaultId,
      originalNoteId: note.id,
      localOnly,
      properties: properties && {
        status: properties.status, dueDate: properties.dueDate,
        assignee: properties.assignee, tags: [...properties.tags],
      },
      title: note.title,
      filePath: note.filePath,
      folderPath: deriveFolderPath(note.filePath),
      content: note.content,
      deletedAt: Date.now(),
    };
    const next = pruneExpiredTrash([entry, ...get().trash]);
    saveJson(TRASH_STORAGE_KEY, next, true);
    set({ trash: next });
    return entry;
  },

  removeFromTrash: (trashId) => {
    const next = get().trash.filter((item) => item.id !== trashId);
    saveJson(TRASH_STORAGE_KEY, next);
    set({ trash: next });
  },

  emptyTrash: (vaultId) => {
    const next = get().trash.filter((item) => item.vaultId !== vaultId);
    saveJson(TRASH_STORAGE_KEY, next);
    set({ trash: next });
  },

  getVaultTrash: (vaultId) => {
    return pruneExpiredTrash(get().trash).filter((item) => item.vaultId === vaultId);
  },

  recordVersion: (vaultId, note, reason = 'auto') => {
    const key = `${vaultId}::${note.id}`;
    const existing = get().versions[key] ?? [];
    const latest = existing[0];
    const now = Date.now();

    if (latest && latest.content === note.content && latest.title === note.title) {
      return null;
    }
    if (reason === 'auto' && latest && now - latest.savedAt < AUTO_SNAPSHOT_INTERVAL_MS) {
      return null;
    }

    const snap: NoteVersionSnapshot = {
      id: `ver-${crypto.randomUUID()}`,
      vaultId,
      noteId: note.id,
      title: note.title,
      content: note.content,
      savedAt: now,
      reason,
    };

    const nextList = [snap, ...existing].slice(0, MAX_VERSIONS_PER_NOTE);
    const nextMap = { ...get().versions, [key]: nextList };
    saveJson(HISTORY_STORAGE_KEY, nextMap);
    set({ versions: nextMap });
    return snap;
  },

  getNoteVersions: (vaultId, noteId) => {
    return get().versions[`${vaultId}::${noteId}`] ?? [];
  },
}));

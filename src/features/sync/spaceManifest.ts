import * as Y from 'yjs';
import type { NoteTemplate } from '../templates/templateEngine';
import type { NoteStatus } from '../../types';
import {
  TAG_SYNC_STEP1,
  TAG_SYNC_STEP2,
  TAG_UPDATE,
  decodeFrame,
  encodeFrame,
} from './yjsBridge';

export interface ManifestNoteRecord {
  attachmentHashes?: Record<string, string>;
  id: string;
  filePath: string;
  folderPath: string;
  title: string;
  content: string;
  status: NoteStatus;
  dueDate: string | null;
  assignee: string | null;
  tags: string[];
  deletedAt: number | null;
  updatedAt: number;
}

/**
 * Lightweight policy record synced inside the user's personal SpaceManifest so
 * team-shared folder mappings propagate across the user's own devices.
 * Privacy invariant: device-local `excluded` flags are NEVER stored here.
 */
export interface ManifestFolderPolicy {
  folderPath: string;
  syncMode: 'cloud_shared' | 'cloud_private';
  spaceId: string | null;
  updatedAt: number;
}

function stringArraysEqual(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function isSameManifestEntryPayload(a: ManifestNoteRecord, b: ManifestNoteRecord): boolean {
  return (
    a.id === b.id &&
    a.filePath === b.filePath &&
    a.folderPath === b.folderPath &&
    a.title === b.title &&
    a.content === b.content &&
    Object.keys(a.attachmentHashes ?? {}).length === Object.keys(b.attachmentHashes ?? {}).length &&
    Object.entries(a.attachmentHashes ?? {}).every(([key, hash]) => b.attachmentHashes?.[key] === hash) &&
    a.status === b.status &&
    (a.dueDate ?? null) === (b.dueDate ?? null) &&
    (a.assignee ?? null) === (b.assignee ?? null) &&
    (a.deletedAt ?? null) === (b.deletedAt ?? null) &&
    stringArraysEqual(a.tags, b.tags)
  );
}

function isSamePolicyPayload(a: ManifestFolderPolicy, b: ManifestFolderPolicy): boolean {
  return (
    a.folderPath === b.folderPath &&
    a.syncMode === b.syncMode &&
    (a.spaceId ?? null) === (b.spaceId ?? null)
  );
}

function isSameTemplatePayload(a: NoteTemplate, b: NoteTemplate): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.description === b.description &&
    a.category === b.category &&
    a.content === b.content &&
    (a.defaultFolder ?? null) === (b.defaultFolder ?? null) &&
    (a.deletedAt ?? null) === (b.deletedAt ?? null) &&
    stringArraysEqual(a.defaultTags, b.defaultTags)
  );
}
const ensuredRemoteFolders = new Set<string>();
const RECONNECT_BACKOFF_MS = [500, 1000, 2000, 5000] as const;

export async function ensureRemoteFolderOnServer(params: {
  serverUrl: string;
  spaceId: string;
  folderPath: string;
  authToken: string;
}): Promise<void> {
  const cleanFolder = params.folderPath.trim() || 'root';
  const cacheKey = `${params.serverUrl}|${params.spaceId}|${cleanFolder}`;
  if (ensuredRemoteFolders.has(cacheKey)) return;

  const base = params.serverUrl.trim().replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/spaces/${encodeURIComponent(params.spaceId)}/folders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: `${params.spaceId}::${cleanFolder}`,
        path: cleanFolder,
      }),
    });
    if (res.ok || res.status === 409) {
      ensuredRemoteFolders.add(cacheKey);
    }
  } catch {
    // Offline or unreachable — ignore silently
  }
}

async function requestManifestWsTicket(params: {
  serverUrl: string;
  spaceId: string;
  authToken: string;
}): Promise<{ ticket: string; expiresAt: number; role: 'reader' | 'editor' | 'admin' }> {
  const base = params.serverUrl.trim().replace(/\/+$/, '');
  const res = await fetch(
    `${base}/spaces/${encodeURIComponent(params.spaceId)}/manifest/ws-ticket`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.authToken}`,
      },
    }
  );
  if (!res.ok) {
    throw new Error(`Manifest WS ticket failed (HTTP ${res.status})`);
  }
  return (await res.json()) as {
    ticket: string;
    expiresAt: number;
    role: 'reader' | 'editor' | 'admin';
  };
}

function buildManifestWsUrl(serverUrl: string, spaceId: string, ticket: string): string {
  const base = serverUrl.trim().replace(/\/+$/, '');
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  const url = new URL(`${wsBase}/spaces/${encodeURIComponent(spaceId)}/manifest/ws`);
  url.searchParams.set('ticket', ticket);
  return url.toString();
}

export class SpaceManifestSession {
  readonly spaceId: string;
  private readonly doc = new Y.Doc();
  private readonly notesMap: Y.Map<string>;
  private readonly policiesMap: Y.Map<string>;
  private readonly templatesMap: Y.Map<string>;
  private socket: WebSocket | null = null;
  private disposed = false;
  private readOnly = false;
  private initialSynced = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private connectParams: {
    serverUrl: string;
    authToken: string;
    onRemoteManifest: (
      entries: ManifestNoteRecord[],
      isInitial: boolean,
      changedIds?: ReadonlySet<string>
    ) => void;
    onRemotePolicies?: (policies: ManifestFolderPolicy[]) => void;
    onRemoteTemplates?: (templates: NoteTemplate[]) => void;
    onStatusChange?: (status: 'connecting' | 'synced' | 'offline') => void;
  } | null = null;

  constructor(spaceId: string) {
    this.spaceId = spaceId;
    this.notesMap = this.doc.getMap<string>('notes');
    this.policiesMap = this.doc.getMap<string>('folderPolicies');
    this.templatesMap = this.doc.getMap<string>('templates');
  }

  get isInitialSynced(): boolean {
    return this.initialSynced;
  }

  get isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  getAllEntries(): ManifestNoteRecord[] {
    const out: ManifestNoteRecord[] = [];
    for (const raw of this.notesMap.values()) {
      if (typeof raw !== 'string') continue;
      try {
        const parsed = JSON.parse(raw) as ManifestNoteRecord;
        if (parsed && typeof parsed.id === 'string') {
          out.push(parsed);
        }
      } catch {
        // Ignore malformed entry
      }
    }
    return out;
  }

  getEntry(noteId: string): ManifestNoteRecord | null {
    const raw = this.notesMap.get(noteId);
    if (typeof raw !== 'string') return null;
    try {
      return JSON.parse(raw) as ManifestNoteRecord;
    } catch {
      return null;
    }
  }

  getAllPolicies(): ManifestFolderPolicy[] {
    const out: ManifestFolderPolicy[] = [];
    for (const raw of this.policiesMap.values()) {
      if (typeof raw !== 'string') continue;
      try {
        const parsed = JSON.parse(raw) as ManifestFolderPolicy;
        if (
          parsed &&
          typeof parsed.folderPath === 'string' &&
          (parsed.syncMode === 'cloud_shared' || parsed.syncMode === 'cloud_private')
        ) {
          out.push(parsed);
        }
      } catch {
        // Ignore malformed policy
      }
    }
    return out;
  }

  upsertFolderPolicy(policy: ManifestFolderPolicy): void {
    if (this.disposed || this.readOnly) return;
    const key = policy.folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const prevRaw = this.policiesMap.get(key);
    let prev: ManifestFolderPolicy | null = null;
    if (typeof prevRaw === 'string') {
      try {
        prev = JSON.parse(prevRaw) as ManifestFolderPolicy;
      } catch {
        prev = null;
      }
    }
    const candidate: ManifestFolderPolicy = {
      folderPath: key,
      syncMode: policy.syncMode,
      spaceId: policy.spaceId,
      updatedAt: policy.updatedAt,
    };
    // M-13 Fix: Compare semantic payload BEFORE bumping updatedAt so identical state never re-emits!
    if (prev && isSamePolicyPayload(prev, candidate)) return;

    const normalized: ManifestFolderPolicy = {
      ...candidate,
      updatedAt: Math.max(policy.updatedAt, Date.now(), (prev?.updatedAt ?? 0) + 1),
    };
    const serialized = JSON.stringify(normalized);

    let captured: Uint8Array | null = null;
    const listener = (update: Uint8Array, origin: unknown) => {
      if (origin === 'local') captured = update;
    };
    this.doc.on('update', listener);
    this.doc.transact(() => {
      this.policiesMap.set(key, serialized);
    }, 'local');
    this.doc.off('update', listener);

    if (captured && this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(encodeFrame(TAG_UPDATE, captured));
    }
  }

  getAllTemplates(): NoteTemplate[] {
    const out: NoteTemplate[] = [];
    for (const raw of this.templatesMap.values()) {
      if (typeof raw !== 'string') continue;
      try {
        const parsed = JSON.parse(raw) as NoteTemplate;
        if (parsed && typeof parsed.id === 'string' && typeof parsed.name === 'string') {
          out.push(parsed);
        }
      } catch {
        // Ignore malformed template entry
      }
    }
    return out;
  }

  upsertTemplate(template: NoteTemplate): void {
    if (this.disposed || this.readOnly) return;
    const prevRaw = this.templatesMap.get(template.id);
    let prev: NoteTemplate | null = null;
    if (typeof prevRaw === 'string') {
      try {
        prev = JSON.parse(prevRaw) as NoteTemplate;
      } catch {
        prev = null;
      }
    }
    // M-13 Fix: Compare semantic template fields BEFORE bumping updatedAt!
    if (prev && isSameTemplatePayload(prev, template)) return;

    const normalized: NoteTemplate = {
      ...template,
      isCustom: true,
      updatedAt: Math.max(template.updatedAt ?? Date.now(), (prev?.updatedAt ?? 0) + 1),
    };
    const serialized = JSON.stringify(normalized);

    let captured: Uint8Array | null = null;
    const listener = (update: Uint8Array, origin: unknown) => {
      if (origin === 'local') captured = update;
    };
    this.doc.on('update', listener);
    this.doc.transact(() => {
      this.templatesMap.set(normalized.id, serialized);
    }, 'local');
    this.doc.off('update', listener);

    if (captured && this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(encodeFrame(TAG_UPDATE, captured));
    }
  }

  async connect(params: {
    serverUrl: string;
    authToken: string;
    onRemoteManifest: (
      entries: ManifestNoteRecord[],
      isInitial: boolean,
      changedIds?: ReadonlySet<string>
    ) => void;
    onRemotePolicies?: (policies: ManifestFolderPolicy[]) => void;
    onRemoteTemplates?: (templates: NoteTemplate[]) => void;
    onStatusChange?: (status: 'connecting' | 'synced' | 'offline') => void;
  }): Promise<void> {
    if (this.disposed) return;
    this.connectParams = params;
    if (!params.authToken.trim() || typeof WebSocket === 'undefined') return;
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.clearReconnectTimer();
    params.onStatusChange?.('connecting');

    let ticketRes: {
      ticket: string;
      expiresAt: number;
      role: 'reader' | 'editor' | 'admin';
    };
    try {
      ticketRes = await requestManifestWsTicket({
        serverUrl: params.serverUrl,
        spaceId: this.spaceId,
        authToken: params.authToken,
      });
    } catch {
      if (!this.disposed) {
        params.onStatusChange?.('offline');
        this.scheduleReconnect();
      }
      return;
    }

    if (this.disposed) return;
    this.readOnly = ticketRes.role === 'reader';
    const wsUrl = buildManifestWsUrl(params.serverUrl, this.spaceId, ticketRes.ticket);
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.socket = ws;

    ws.onopen = () => {
      if (this.disposed || this.socket !== ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }
      this.reconnectAttempts = 0;
      params.onStatusChange?.('synced');
      ws.send(encodeFrame(TAG_SYNC_STEP1, Y.encodeStateVector(this.doc)));
    };

    ws.onmessage = (ev) => {
      if (this.disposed || this.socket !== ws) return;
      if (typeof ev.data === 'string') return;
      const frame = decodeFrame(ev.data as ArrayBuffer);
      if (!frame) return;

      if (frame.tag === TAG_SYNC_STEP1) {
        if (!this.readOnly && ws.readyState === WebSocket.OPEN) {
          const diff = Y.encodeStateAsUpdate(this.doc, frame.payload);
          ws.send(encodeFrame(TAG_SYNC_STEP2, diff));
        }
        return;
      }

      if (frame.tag === TAG_SYNC_STEP2) {
        Y.applyUpdate(this.doc, frame.payload, 'remote');
        const wasFirst = !this.initialSynced;
        this.initialSynced = true;
        const policies = this.getAllPolicies();
        if (policies.length > 0) {
          params.onRemotePolicies?.(policies);
        }
        const templates = this.getAllTemplates();
        if (templates.length > 0 || wasFirst) {
          params.onRemoteTemplates?.(templates);
        }
        params.onRemoteManifest(this.getAllEntries(), wasFirst);
        return;
      }

      if (frame.tag === TAG_UPDATE) {
        // M-12 Fix: Capture exact mutated keys in notesMap/policiesMap/templatesMap so
        // incremental updates don't force O(N^2) full-manifest reprocessing!
        const changedNoteIds = new Set<string>();
        let policiesMutated = false;
        let templatesMutated = false;
        const noteObserver = (ev: Y.YMapEvent<string>) => {
          for (const k of ev.keysChanged) changedNoteIds.add(k);
        };
        const policyObserver = (ev: Y.YMapEvent<string>) => {
          if (ev.keysChanged.size > 0) policiesMutated = true;
        };
        const templateObserver = (ev: Y.YMapEvent<string>) => {
          if (ev.keysChanged.size > 0) templatesMutated = true;
        };
        this.notesMap.observe(noteObserver);
        this.policiesMap.observe(policyObserver);
        this.templatesMap.observe(templateObserver);
        try {
          Y.applyUpdate(this.doc, frame.payload, 'remote');
        } finally {
          this.notesMap.unobserve(noteObserver);
          this.policiesMap.unobserve(policyObserver);
          this.templatesMap.unobserve(templateObserver);
        }
        this.initialSynced = true;
        if (policiesMutated) {
          const policies = this.getAllPolicies();
          if (policies.length > 0) params.onRemotePolicies?.(policies);
        }
        if (templatesMutated) {
          const templates = this.getAllTemplates();
          if (templates.length > 0) params.onRemoteTemplates?.(templates);
        }
        if (changedNoteIds.size > 0) {
          const entries = Array.from(changedNoteIds, id => this.getEntry(id))
            .filter((entry): entry is ManifestNoteRecord => entry !== null);
          params.onRemoteManifest(entries, false, changedNoteIds);
        }
      }
    };

    ws.onclose = () => {
      if (this.socket === ws) {
        this.socket = null;
        if (!this.disposed) {
          params.onStatusChange?.('offline');
          this.scheduleReconnect();
        }
      }
    };
  }

  reconnectNow(): void {
    if (this.disposed || !this.connectParams) return;
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.reconnectAttempts = 0;
    this.clearReconnectTimer();
    void this.connect(this.connectParams);
  }

  /**
   * H-08 Fix: Ensures an open WebSocket connection to the server (when online/authenticated)
   * and transmits deletion tombstones, returning true ONLY if actually sent over an open socket.
   */
  async ensureConnectedAndSendTombstones(params: {
    serverUrl: string;
    authToken: string;
    notes: Array<{ id: string; filePath: string; folderPath: string; title: string }>;
    timeoutMs?: number;
  }): Promise<boolean> {
    if (this.disposed || this.readOnly || !params.authToken.trim()) return false;

    if (!this.isConnected && typeof WebSocket !== 'undefined') {
      await this.connect({
        serverUrl: params.serverUrl,
        authToken: params.authToken,
        onRemoteManifest: this.connectParams?.onRemoteManifest ?? (() => undefined),
        onRemotePolicies: this.connectParams?.onRemotePolicies,
        onRemoteTemplates: this.connectParams?.onRemoteTemplates,
        onStatusChange: this.connectParams?.onStatusChange,
      });

      if (!this.isConnected && this.socket) {
        const ws = this.socket;
        const timeout = params.timeoutMs ?? 3000;
        await new Promise<void>((resolve) => {
          const timer = globalThis.setTimeout(() => done(), timeout);
          const done = () => {
            globalThis.clearTimeout(timer);
            ws.removeEventListener('open', done);
            ws.removeEventListener('error', done);
            ws.removeEventListener('close', done);
            resolve();
          };
          ws.addEventListener('open', done);
          ws.addEventListener('error', done);
          ws.addEventListener('close', done);
        });
      }
    }

    if (!this.isConnected || this.readOnly || this.disposed) return false;
    for (const item of params.notes) {
      this.markDeleted(item);
    }
    return this.isConnected;
  }

  upsertEntry(entry: ManifestNoteRecord): void {
    if (this.disposed || this.readOnly) return;
    const prev = this.getEntry(entry.id);
    // M-13 Fix: Compare semantic content/metadata BEFORE bumping updatedAt so identical
    // saves never emit redundant WebSocket updates!
    if (prev && isSameManifestEntryPayload(prev, entry)) return;

    const monotonicTs = prev
      ? Math.max(entry.updatedAt, prev.updatedAt + 1)
      : entry.updatedAt;
    const normalized: ManifestNoteRecord = {
      ...entry,
      updatedAt: monotonicTs,
    };
    const serialized = JSON.stringify(normalized);

    let captured: Uint8Array | null = null;
    const listener = (update: Uint8Array, origin: unknown) => {
      if (origin === 'local') captured = update;
    };
    this.doc.on('update', listener);
    this.doc.transact(() => {
      this.notesMap.set(normalized.id, serialized);
    }, 'local');
    this.doc.off('update', listener);

    if (captured && this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(encodeFrame(TAG_UPDATE, captured));
    }
  }

  markDeleted(params: {
    id: string;
    filePath: string;
    folderPath: string;
    title: string;
  }): void {
    if (this.disposed || this.readOnly) return;
    const prev = this.getEntry(params.id);
    const now = Math.max(Date.now(), (prev?.updatedAt ?? 0) + 1);
    const tombstone: ManifestNoteRecord = {
      id: params.id,
      filePath: params.filePath,
      folderPath: params.folderPath,
      title: '',
      content: '',
      status: '대기',
      dueDate: null,
      assignee: null,
      tags: [],
      deletedAt: now,
      updatedAt: now,
    };
    this.upsertEntry(tombstone);
  }

  private scheduleReconnect(): void {
    if (this.disposed || !this.connectParams) return;
    this.clearReconnectTimer();
    if (typeof window === 'undefined') return;
    const idx = Math.min(this.reconnectAttempts, RECONNECT_BACKOFF_MS.length - 1);
    const delay = RECONNECT_BACKOFF_MS[idx];
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed && this.connectParams) {
        void this.connect(this.connectParams);
      }
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  destroy(): void {
    this.disposed = true;
    this.connectParams = null;
    this.clearReconnectTimer();
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.close();
      } catch {
        // ignore
      }
    }
    try {
      this.doc.destroy();
    } catch {
      // ignore
    }
  }
}

export class SpaceManifestManager {
  private sessions = new Map<string, SpaceManifestSession>();

  get sessionCount(): number {
    return this.sessions.size;
  }

  switchVault(_vaultId: string | null): void {
    this.disconnectAll();
  }

  getSession(spaceId: string): SpaceManifestSession | undefined {
    return this.sessions.get(spaceId);
  }

  getOrCreateSession(spaceId: string): SpaceManifestSession {
    const existing = this.sessions.get(spaceId);
    if (existing) return existing;
    const created = new SpaceManifestSession(spaceId);
    this.sessions.set(spaceId, created);
    return created;
  }

  reconnectAll(): void {
    for (const s of this.sessions.values()) {
      s.reconnectNow();
    }
  }

  disconnectUnusedSpaces(activeSpaceIds: Set<string>): void {
    for (const [spaceId, session] of this.sessions.entries()) {
      if (!activeSpaceIds.has(spaceId)) {
        session.destroy();
        this.sessions.delete(spaceId);
      }
    }
  }

  disconnectAll(): void {
    for (const s of this.sessions.values()) {
      s.destroy();
    }
    this.sessions.clear();
  }
}

export const spaceManifestManager = new SpaceManifestManager();

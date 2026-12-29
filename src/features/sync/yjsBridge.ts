import * as Y from 'yjs';
import type { NoteStatus } from '../../types';

export const TAG_SYNC_STEP1 = 0;
export const TAG_SYNC_STEP2 = 1;
export const TAG_UPDATE = 2;

export type SyncMessageTag =
  | typeof TAG_SYNC_STEP1
  | typeof TAG_SYNC_STEP2
  | typeof TAG_UPDATE;

export function encodeFrame(tag: SyncMessageTag, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.byteLength + 1);
  out[0] = tag;
  out.set(payload, 1);
  return out;
}

export function decodeFrame(
  data: ArrayBuffer | Uint8Array
): { tag: SyncMessageTag; payload: Uint8Array } | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 1) return null;
  const tag = bytes[0];
  if (tag !== TAG_SYNC_STEP1 && tag !== TAG_SYNC_STEP2 && tag !== TAG_UPDATE) {
    return null;
  }
  return { tag, payload: bytes.subarray(1) };
}

export function redactUrlSecrets(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of ['token', 'ticket', 'auth', 'authorization']) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/([?&](?:token|ticket|auth)=)[^&]+/gi, '$1[REDACTED]');
  }
}

/**
 * Issue 06 Fix: Exchanges a long-lived Bearer token (sent ONLY in the
 * Authorization header) for a short-lived, single-use WebSocket ticket so the
 * Bearer token never appears in WebSocket URLs or access logs.
 */
export async function requestWsTicket(params: {
  serverUrl: string;
  spaceId: string;
  folderId: string;
  docId: string;
  authToken: string;
}): Promise<{ ticket: string; expiresAt: number; role: 'reader' | 'editor' | 'admin' }> {
  const base = params.serverUrl.trim().replace(/\/+$/, '');
  const endpoint = `${base}/spaces/${encodeURIComponent(
    params.spaceId
  )}/folders/${encodeURIComponent(params.folderId)}/documents/${encodeURIComponent(
    params.docId
  )}/ws-ticket`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.authToken}`,
    },
  });
  if (!res.ok) {
    throw new Error(`WebSocket ticket request failed (HTTP ${res.status})`);
  }
  return (await res.json()) as {
    ticket: string;
    expiresAt: number;
    role: 'reader' | 'editor' | 'admin';
  };
}

export function buildWsUrl(params: {
  serverUrl: string;
  spaceId: string;
  folderId: string;
  docId: string;
  ticket?: string;
}): string {
  const base = params.serverUrl.trim().replace(/\/+$/, '');
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  const url = new URL(
    `${wsBase}/spaces/${encodeURIComponent(params.spaceId)}/folders/${encodeURIComponent(
      params.folderId
    )}/documents/${encodeURIComponent(params.docId)}/ws`
  );
  if (params.ticket) {
    url.searchParams.set('ticket', params.ticket);
  }
  return url.toString();
}

export interface ExternalConflictResult {
  conflictFilePath: string;
  diskContent: string;
}

/**
 * Invariant #1: When a synced note's .md file was edited externally offline
 * (diskHash !== lastExportedHash), never overwrite it. Create a .conflict-<ts>.md copy.
 */
export function detectExternalDiskConflict(params: {
  filePath: string;
  diskHash: string;
  lastExportedHash: string | null;
  diskContent: string;
  nowMs?: number;
}): ExternalConflictResult | null {
  if (!params.lastExportedHash || params.diskHash === params.lastExportedHash) {
    return null;
  }
  const ts = params.nowMs ?? Date.now();
  const conflictFilePath = params.filePath.endsWith('.md')
    ? params.filePath.replace(/\.md$/i, `.conflict-${ts}.md`)
    : `${params.filePath}.conflict-${ts}.md`;
  return {
    conflictFilePath,
    diskContent: params.diskContent,
  };
}

export interface YjsMetadataPatch {
  title?: string;
  status?: NoteStatus;
  dueDate?: string | null;
  assignee?: string | null;
  tags?: string[];
}

function hasAnyStateVectorEntries(svBytes: Uint8Array): boolean {
  try {
    return Y.decodeStateVector(svBytes).size > 0;
  } catch {
    return false;
  }
}

function docHasHistory(doc: Y.Doc): boolean {
  return Y.decodeStateVector(Y.encodeStateVector(doc)).size > 0;
}

export interface YjsSessionOptions {
  vaultId?: string;
  noteId: string;
  readOnly?: boolean;
  persistedState?: Uint8Array | null;
  pendingDiskContent?: string | null;
  lastExportedHash?: string | null;
  onPersist?: (stateBlob: Uint8Array, lastExportedHash: string | null) => void;
}

/**
 * SSOT CRDT document session for a single note inside a synced folder.
 *
 * Critical 03 Fix:
 * - Never inserts local markdown into a fresh Y.Doc on construction.
 * - Restores persisted Yjs binary snapshot when available so CRDT item IDs
 *   and state vectors survive restarts without duplicating text.
 * - When no persisted Yjs state exists, keeps Y.Doc empty until either:
 *   (a) initial server sync (STEP2) confirms the server room is completely empty,
 *   (b) `bootstrapBrandNewNote()` is explicitly called for a newly created UUID note, or
 *   (c) the user performs an explicit offline edit.
 */
export class YjsNoteSession {
  readonly vaultId: string;
  readonly noteId: string;
  readonly doc: Y.Doc;
  lastExportedHash: string | null = null;
  divergedBootstrapContent: string | null = null;

  private initialized = false;
  private readOnly = false;
  private pendingBootstrapContent: string | null = null;
  private disposed = false;
  private socket: WebSocket | null = null;
  private onPersist?: (stateBlob: Uint8Array, lastExportedHash: string | null) => void;

  constructor(
    noteIdOrOptions: string | YjsSessionOptions,
    legacyPendingDiskContent?: string
  ) {
    const opts: YjsSessionOptions =
      typeof noteIdOrOptions === 'string'
        ? {
            vaultId: 'default',
            noteId: noteIdOrOptions,
            pendingDiskContent: legacyPendingDiskContent ?? null,
          }
        : noteIdOrOptions;

    this.vaultId = opts.vaultId ?? 'default';
    this.noteId = opts.noteId;
    this.readOnly = opts.readOnly === true;
    this.doc = new Y.Doc();
    this.lastExportedHash = opts.lastExportedHash ?? null;
    this.onPersist = opts.onPersist;

    if (opts.persistedState && opts.persistedState.byteLength > 0) {
      Y.applyUpdate(this.doc, opts.persistedState, 'storage');
      this.initialized = docHasHistory(this.doc);
      this.pendingBootstrapContent = this.initialized
        ? null
        : opts.pendingDiskContent ?? null;
    } else {
      this.initialized = false;
      this.pendingBootstrapContent = opts.pendingDiskContent ?? null;
    }
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  get isReadOnly(): boolean {
    return this.readOnly;
  }

  get isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  setReadOnly(readOnly: boolean): void {
    this.readOnly = readOnly;
  }

  encodePersistedState(): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc);
  }

  persistNow(): void {
    if (this.initialized && !this.disposed) {
      this.onPersist?.(this.encodePersistedState(), this.lastExportedHash);
    }
  }

  setLastExportedHash(hash: string | null): void {
    this.lastExportedHash = hash;
    this.persistNow();
  }

  /**
   * Call ONLY when a brand-new note (with a fresh UUID that cannot exist on the server)
   * is created locally so its initial content becomes the canonical CRDT root.
   */
  bootstrapBrandNewNote(initialContent: string): Uint8Array | null {
    if (this.disposed) return null;
    this.pendingBootstrapContent = null;
    this.initialized = true;
    return this.applyLocalContent(initialContent);
  }

  getContent(): string {
    if (!this.initialized && !docHasHistory(this.doc)) {
      return this.pendingBootstrapContent ?? '';
    }
    return this.doc.getText('content').toString();
  }

  getMetadata(): YjsMetadataPatch {
    const meta = this.doc.getMap<unknown>('metadata');
    return {
      title: typeof meta.get('title') === 'string' ? (meta.get('title') as string) : undefined,
      status: typeof meta.get('status') === 'string' ? (meta.get('status') as NoteStatus) : undefined,
      dueDate:
        typeof meta.get('dueDate') === 'string' || meta.get('dueDate') === null
          ? (meta.get('dueDate') as string | null)
          : undefined,
      assignee:
        typeof meta.get('assignee') === 'string' || meta.get('assignee') === null
          ? (meta.get('assignee') as string | null)
          : undefined,
      tags: Array.isArray(meta.get('tags')) ? (meta.get('tags') as string[]) : undefined,
    };
  }

  applyLocalContent(nextContent: string): Uint8Array | null {
    if (this.disposed || this.readOnly) return null;

    // If uninitialized and offline, user explicitly edited the note locally
    if (!this.initialized && !docHasHistory(this.doc)) {
      this.pendingBootstrapContent = null;
      this.initialized = true;
    }

    const ytext = this.doc.getText('content');
    const prev = ytext.toString();
    if (prev === nextContent) return null;

    let capturedUpdate: Uint8Array | null = null;
    const listener = (update: Uint8Array, origin: unknown) => {
      if (origin === 'local') capturedUpdate = update;
    };
    this.doc.on('update', listener);
    this.doc.transact(() => {
      let prefix = 0;
      const minLen = Math.min(prev.length, nextContent.length);
      while (prefix < minLen && prev[prefix] === nextContent[prefix]) prefix += 1;

      let prevEnd = prev.length;
      let nextEnd = nextContent.length;
      while (
        prevEnd > prefix &&
        nextEnd > prefix &&
        prev[prevEnd - 1] === nextContent[nextEnd - 1]
      ) {
        prevEnd -= 1;
        nextEnd -= 1;
      }

      if (prevEnd > prefix) ytext.delete(prefix, prevEnd - prefix);
      if (nextEnd > prefix) ytext.insert(prefix, nextContent.slice(prefix, nextEnd));
    }, 'local');
    this.doc.off('update', listener);

    if (capturedUpdate) {
      this.initialized = true;
      this.onPersist?.(this.encodePersistedState(), this.lastExportedHash);
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(encodeFrame(TAG_UPDATE, capturedUpdate));
      }
    }
    return capturedUpdate;
  }

  applyLocalMetadata(patch: YjsMetadataPatch): Uint8Array | null {
    if (this.disposed || this.readOnly) return null;
    let capturedUpdate: Uint8Array | null = null;
    const listener = (update: Uint8Array, origin: unknown) => {
      if (origin === 'local') capturedUpdate = update;
    };
    this.doc.on('update', listener);
    this.doc.transact(() => {
      const meta = this.doc.getMap<unknown>('metadata');
      if (patch.title !== undefined) meta.set('title', patch.title);
      if (patch.status !== undefined) meta.set('status', patch.status);
      if (patch.dueDate !== undefined) meta.set('dueDate', patch.dueDate);
      if (patch.assignee !== undefined) meta.set('assignee', patch.assignee);
      if (patch.tags !== undefined) meta.set('tags', patch.tags);
    }, 'local');
    this.doc.off('update', listener);

    if (capturedUpdate) {
      this.initialized = true;
      this.onPersist?.(this.encodePersistedState(), this.lastExportedHash);
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(encodeFrame(TAG_UPDATE, capturedUpdate));
      }
    }
    return capturedUpdate;
  }

  /**
   * Handles incoming binary protocol frame from sync-server YjsRoom and returns
   * any response frame (e.g. STEP2 reply to server STEP1, or initial bootstrap UPDATE
   * ONLY when the server room is confirmed empty on STEP2).
   */
  handleRemoteFrame(frameBytes: ArrayBuffer | Uint8Array): Uint8Array | null {
    if (this.disposed) return null;
    const frame = decodeFrame(frameBytes);
    if (!frame) return null;

    if (frame.tag === TAG_SYNC_STEP1) {
      // Issue 11 Fix: Read-only clients NEVER reply with SYNC_STEP2 writes.
      if (this.readOnly) {
        return null;
      }
      // If server already has CRDT history and we had no persisted Yjs lineage,
      // do NOT bootstrap local markdown as a duplicate insert!
      if (!this.initialized && hasAnyStateVectorEntries(frame.payload)) {
        const pending = this.pendingBootstrapContent;
        this.pendingBootstrapContent = null;
        if (pending !== null) {
          // Remember pending content only to check divergence after STEP2 arrives
          this.divergedBootstrapContent = pending;
        }
      }
      const diff = Y.encodeStateAsUpdate(this.doc, frame.payload);
      return encodeFrame(TAG_SYNC_STEP2, diff);
    }

    if (frame.tag === TAG_SYNC_STEP2) {
      Y.applyUpdate(this.doc, frame.payload, 'remote');
      if (docHasHistory(this.doc)) {
        // Canonical CRDT history received from server/peer!
        const candidateConflict =
          this.divergedBootstrapContent ?? this.pendingBootstrapContent;
        this.pendingBootstrapContent = null;
        this.initialized = true;
        const remoteText = this.doc.getText('content').toString();
        if (
          candidateConflict &&
          candidateConflict.trim().length > 0 &&
          candidateConflict !== remoteText
        ) {
          this.divergedBootstrapContent = candidateConflict;
        } else {
          this.divergedBootstrapContent = null;
        }
        this.onPersist?.(this.encodePersistedState(), this.lastExportedHash);
        return null;
      }

      // Issue 11 Fix: Read-only sessions never bootstrap writes to an empty server room.
      if (this.readOnly) {
        this.pendingBootstrapContent = null;
        this.initialized = true;
        return null;
      }

      // Server room is confirmed completely empty AND we have initial local markdown!
      if (!this.initialized && this.pendingBootstrapContent !== null) {
        const seed = this.pendingBootstrapContent;
        this.pendingBootstrapContent = null;
        this.divergedBootstrapContent = null;
        this.initialized = true;
        if (seed.length > 0) {
          const update = this.applyLocalContent(seed);
          if (update) {
            // Note: applyLocalContent already sent over socket if socket is open,
            // and we also return the frame for direct frame-level callers/tests.
            if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
              return encodeFrame(TAG_UPDATE, update);
            }
          }
        } else {
          this.onPersist?.(this.encodePersistedState(), this.lastExportedHash);
        }
      }
      return null;
    }

    if (frame.tag === TAG_UPDATE) {
      Y.applyUpdate(this.doc, frame.payload, 'remote');
      if (docHasHistory(this.doc)) {
        this.pendingBootstrapContent = null;
        this.initialized = true;
        this.onPersist?.(this.encodePersistedState(), this.lastExportedHash);
      }
      return null;
    }

    return null;
  }

  createStep1Frame(): Uint8Array {
    return encodeFrame(TAG_SYNC_STEP1, Y.encodeStateVector(this.doc));
  }

  connectWebSocket(params: {
    serverUrl: string;
    spaceId: string;
    folderId: string;
    ticket: string;
    readOnly?: boolean;
    onRemoteChange: (
      content: string,
      meta: YjsMetadataPatch,
      divergedLocalContent: string | null
    ) => void;
    onStatusChange?: (status: 'connecting' | 'synced' | 'offline') => void;
  }): void {
    if (this.disposed) return;
    this.disconnect();
    if (!params.ticket || !params.spaceId || typeof WebSocket === 'undefined') return;
    if (params.readOnly !== undefined) {
      this.readOnly = params.readOnly;
    }

    params.onStatusChange?.('connecting');
    const url = buildWsUrl({
      serverUrl: params.serverUrl,
      spaceId: params.spaceId,
      folderId: params.folderId,
      docId: this.noteId,
      ticket: params.ticket,
    });
    const ws = new WebSocket(url);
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
      params.onStatusChange?.('synced');
      // Both editors and readers may send STEP1 to pull deltas from server;
      // server only sends STEP1 to writers and sends STEP2 directly to readers.
      ws.send(this.createStep1Frame());
    };

    ws.onmessage = (ev) => {
      if (this.disposed || this.socket !== ws) return;
      if (typeof ev.data === 'string') return;
      const frame = decodeFrame(ev.data as ArrayBuffer);
      const reply = this.handleRemoteFrame(ev.data as ArrayBuffer);
      if (reply && !this.disposed && !this.readOnly && ws.readyState === WebSocket.OPEN) {
        ws.send(reply);
      }
      // Issue 12 Fix: Deliver remote state (including empty string `""` and metadata changes)
      // whenever a remote STEP2 or UPDATE frame arrives.
      if (
        !this.disposed &&
        this.initialized &&
        frame &&
        (frame.tag === TAG_SYNC_STEP2 || frame.tag === TAG_UPDATE)
      ) {
        const diverged = this.divergedBootstrapContent;
        this.divergedBootstrapContent = null;
        params.onRemoteChange(this.getContent(), this.getMetadata(), diverged);
      }
    };

    ws.onclose = () => {
      if (this.socket === ws) {
        this.socket = null;
        if (!this.disposed) {
          params.onStatusChange?.('offline');
        }
      }
    };
  }

  disconnect(): void {
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.close();
      } catch {
        // ignore close errors
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.persistNow();
    this.disposed = true;
    this.onPersist = undefined;
    this.disconnect();
  }

  destroy(): void {
    this.dispose();
    try {
      this.doc.destroy();
    } catch {
      // ignore double-destroy
    }
  }
}

export const DEFAULT_MAX_YJS_SESSIONS = 15;

export class SyncManager {
  private readonly maxSessions: number;
  private activeVaultId: string | null = null;
  private activeNoteKey: string | null = null;
  private sessions = new Map<string, YjsNoteSession>();

  constructor(maxSessions = DEFAULT_MAX_YJS_SESSIONS) {
    this.maxSessions = Math.max(1, maxSessions);
  }

  get currentVaultId(): string | null {
    return this.activeVaultId;
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  /**
   * Critical 04 Fix:
   * Immediately disposes & destroys all WebSockets and Yjs sessions from the
   * previous Vault before activating the new Vault.
   */
  switchVault(vaultId: string | null): void {
    this.disconnectAll();
    this.activeVaultId = vaultId;
    this.activeNoteKey = null;
  }

  setActiveNote(vaultId: string, noteId: string | null): void {
    if (!noteId) {
      this.activeNoteKey = null;
      return;
    }
    const key = `${vaultId}:${noteId}`;
    this.activeNoteKey = key;
    this.touch(key);
  }

  /**
   * Issue 17 Fix: Persist pending state, close WebSocket, and destroy Y.Doc
   * when a note becomes inactive on note switch.
   */
  deactivateNote(vaultId: string, noteId: string): void {
    this.disconnectNote(vaultId, noteId);
  }

  getSession(vaultId: string, noteId: string): YjsNoteSession | undefined {
    if (this.activeVaultId && this.activeVaultId !== vaultId) return undefined;
    const key = `${vaultId}:${noteId}`;
    const existing = this.sessions.get(key);
    if (existing && !existing.isDisposed) {
      this.touch(key);
      return existing;
    }
    return undefined;
  }

  getOrCreateSession(options: YjsSessionOptions): YjsNoteSession {
    const vaultId = options.vaultId ?? this.activeVaultId ?? 'default';
    if (this.activeVaultId !== null && this.activeVaultId !== vaultId) {
      this.switchVault(vaultId);
    } else if (this.activeVaultId === null) {
      this.activeVaultId = vaultId;
    }

    const key = `${vaultId}:${options.noteId}`;
    const existing = this.sessions.get(key);
    if (existing && !existing.isDisposed) {
      this.touch(key);
      return existing;
    }

    const session = new YjsNoteSession({ ...options, vaultId });
    this.sessions.set(key, session);
    this.evictLruIfNeeded(key);
    return session;
  }

  disconnectNote(vaultId: string, noteId: string): void {
    const key = `${vaultId}:${noteId}`;
    const session = this.sessions.get(key);
    if (session) {
      session.destroy();
      this.sessions.delete(key);
    }
    if (this.activeNoteKey === key) {
      this.activeNoteKey = null;
    }
  }

  disconnectAll(): void {
    for (const s of this.sessions.values()) {
      s.destroy();
    }
    this.sessions.clear();
    this.activeNoteKey = null;
  }

  private touch(key: string): void {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    this.sessions.set(key, session);
  }

  private evictLruIfNeeded(protectedKey: string): void {
    while (this.sessions.size > this.maxSessions) {
      let victimKey: string | null = null;
      for (const candidateKey of this.sessions.keys()) {
        if (candidateKey === protectedKey || candidateKey === this.activeNoteKey) {
          continue;
        }
        victimKey = candidateKey;
        break;
      }
      if (!victimKey) {
        // Fallback if all entries are protected (e.g. maxSessions === 1)
        const first = this.sessions.keys().next();
        if (first.done || first.value === protectedKey) break;
        victimKey = first.value;
      }
      const victim = this.sessions.get(victimKey);
      this.sessions.delete(victimKey);
      victim?.destroy();
    }
  }
}

export const syncManager = new SyncManager();

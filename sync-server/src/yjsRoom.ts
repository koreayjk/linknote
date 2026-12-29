import * as Y from "yjs";
import { isSuspended, membershipConfigured } from "./membership";
import type { Env } from "./index";
import { isRole, type Role } from "./permissions";
import {
  TAG_SYNC_STEP1,
  TAG_SYNC_STEP2,
  TAG_UPDATE,
  decodeMessage,
  encodeMessage,
} from "./protocol";

const SNAPSHOT_KEY = "snapshot";
const WAL_PREFIX = "wal:";
const PERSIST_DELAY_MS = 500;
const MAX_PERSIST_DELAY_MS = 2000;
const MAX_PERSIST_RETRIES = 3;
const MEMBER_CHECK_MS = 60_000;

interface ConnectionState {
  userId: string;
  role: Role;
  canWrite: boolean;
}

export class YjsRoom {
  private readonly ctx: DurableObjectState;
  private doc: Y.Doc;
  private readonly membershipDb?: D1Database;
  private readonly ready: Promise<void>;
  private dirty = false;
  private firstDirtyAt: number | null = null;
  private scheduledAlarmAt: number | null = null;
  private walSeq = 0;
  private walKeys: string[] = [];

  constructor(ctx: DurableObjectState, env: Partial<Env>) {
    this.ctx = ctx;
    this.doc = new Y.Doc();
    this.membershipDb = membershipConfigured(env) ? env.DB : undefined;
    this.ready = ctx.blockConcurrencyWhile(async () => {
      await this.loadSnapshot();
      await this.scheduleMemberCheck();
    });
  }

  async waitForReady(): Promise<void> {
    await this.ready;
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;

    const url = new URL(request.url);
    if (url.pathname === "/revoke" && request.method === "POST") {
      return this.handleRevoke(request);
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const userId = request.headers.get("x-user-id") ?? "";
    const roleHeader = request.headers.get("x-role");
    if (!userId || !isRole(roleHeader)) {
      return new Response("Missing room identity", { status: 400 });
    }

    if (this.membershipDb && await isSuspended(this.membershipDb, userId)) {
      return new Response("Account suspended", { status: 403 });
    }

    const state: ConnectionState = {
      userId,
      role: roleHeader,
      canWrite: roleHeader === "editor" || roleHeader === "admin",
    };

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(state);
    try {
      await this.scheduleMemberCheck();
    } catch {
      server.close(1011, "membership checks unavailable");
      return new Response("Membership checks unavailable", { status: 503 });
    }

    // Issue 11 Fix: Separate read-only handshake so the server NEVER asks a
    // read-only client for SYNC_STEP2 writes (which would close the socket with 1008).
    // Readers receive server state unidirectionally via SYNC_STEP2.
    if (state.canWrite) {
      this.safeSend(
        server,
        encodeMessage(TAG_SYNC_STEP1, Y.encodeStateVector(this.doc)),
      );
    } else {
      this.safeSend(
        server,
        encodeMessage(TAG_SYNC_STEP2, Y.encodeStateAsUpdate(this.doc)),
      );
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    await this.ready;
    // Handshakes and compaction must not see tentative writes.
    return this.ctx.blockConcurrencyWhile(() => this.applyMessage(ws, message));
  }

  private async applyMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string") return;

    const decoded = decodeMessage(message);
    if (!decoded) return;

    const state = this.getConnectionState(ws);
    if (!await this.checkMember(ws, state)) return;
    if (decoded.tag === TAG_SYNC_STEP1) {
      const update = Y.encodeStateAsUpdate(this.doc, decoded.payload);
      this.safeSend(ws, encodeMessage(TAG_SYNC_STEP2, update));
      return;
    }

    if (!state?.canWrite) {
      try {
        ws.close(1008, "read-only");
      } catch {
        // socket already closed
      }
      return;
    }

    if (decoded.tag === TAG_SYNC_STEP2 || decoded.tag === TAG_UPDATE) {
      let appliedUpdate: Uint8Array | null = null;
      const captureUpdate = (update: Uint8Array, origin: unknown) => {
        if (origin === ws) {
          appliedUpdate = update;
        }
      };

      this.doc.on("update", captureUpdate);
      try {
        Y.applyUpdate(this.doc, decoded.payload, ws);
      } catch {
        this.doc.off("update", captureUpdate);
        try {
          ws.close(1003, "invalid update");
        } catch {
          // socket already closed
        }
        return;
      }
      this.doc.off("update", captureUpdate);

      if (appliedUpdate) {
        // Issue 21 & H-10 Fix: Persist update to durable WAL (or fallback snapshot) BEFORE
        // broadcasting. If BOTH persistence paths fail, reload in-memory Y.Doc from durable
        // storage, DO NOT broadcast unpersisted state to peers, and signal failure to sender.
        let durablySaved = await this.appendWalWithRetry(appliedUpdate);
        if (!durablySaved) {
          console.error("[YjsRoom] Failed to persist WAL update after retries; attempting snapshot");
          durablySaved = await this.persistSnapshotWithRetry();
        }
        if (!durablySaved) {
          console.error("[YjsRoom] Both WAL and snapshot persistence failed; rolling back in-memory update");
          this.doc.destroy();
          this.doc = new Y.Doc();
          this.walKeys = [];
          // A failed reload rejects blockConcurrencyWhile and resets the room.
          await this.loadSnapshot();
          try {
            ws.close(1011, "storage persistence failed");
          } catch {
            // socket already closed
          }
          return;
        }
        await this.broadcastUpdate(appliedUpdate, ws);
        await this.scheduleCompaction();
      }
    }
  }

  async webSocketClose(
    _ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    await this.ready;
    if (this.dirty || this.walKeys.length > 0) {
      await this.persistSnapshotWithRetry();
    }
  }

  webSocketError(ws: WebSocket, _error: unknown): void {
    try {
      ws.close(1011, "internal error");
    } catch {
      // socket already closed
    }
  }

  async alarm(): Promise<void> {
    await this.ready;
    this.scheduledAlarmAt = null;
    if (this.dirty || this.walKeys.length > 0) {
      await this.persistSnapshotWithRetry();
    }
    if (this.membershipDb) {
      const sockets = this.ctx.getWebSockets();
      const active = await Promise.all(sockets.map(ws => this.checkMember(ws, this.getConnectionState(ws))));
      if (active.some(Boolean)) await this.scheduleMemberCheck();
    }
  }

  private async handleRevoke(request: Request): Promise<Response> {
    let payload: { userId?: unknown } | null = null;
    try {
      payload = (await request.json()) as { userId?: unknown } | null;
    } catch {
      payload = null;
    }
    const userId = typeof payload?.userId === "string" ? payload.userId : "";
    if (!userId) {
      return new Response(JSON.stringify({ error: "userId is required" }), {
        status: 400,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    let revoked = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const state = this.getConnectionState(ws);
      if (state?.userId === userId) {
        try {
          ws.close(1008, "permission revoked");
        } catch {
          // socket already closed
        }
        revoked += 1;
      }
    }
    return new Response(JSON.stringify({ revoked }), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  private async loadSnapshot(): Promise<void> {
    const stored = await this.ctx.storage.get<Uint8Array | ArrayBuffer>(
      SNAPSHOT_KEY,
    );
    if (stored) {
      const bytes = stored instanceof Uint8Array ? stored : new Uint8Array(stored);
      if (bytes.byteLength > 0) {
        Y.applyUpdate(this.doc, bytes, "snapshot");
      }
    }

    // Replay any uncompacted durable WAL entries after a crash/restart
    if (typeof this.ctx.storage.list === "function") {
      const walMap = await this.ctx.storage.list<Uint8Array | ArrayBuffer>({
        prefix: WAL_PREFIX,
      });
      const sortedKeys = [...walMap.keys()].sort();
      for (const key of sortedKeys) {
        const entry = walMap.get(key);
        if (!entry) continue;
        const bytes = entry instanceof Uint8Array ? entry : new Uint8Array(entry);
        if (bytes.byteLength > 0) {
          Y.applyUpdate(this.doc, bytes, "wal");
        }
        this.walKeys.push(key);
        const seqNum = Number(key.slice(WAL_PREFIX.length));
        if (Number.isFinite(seqNum) && seqNum >= this.walSeq) {
          this.walSeq = seqNum + 1;
        }
      }
      if (this.walKeys.length > 0) {
        this.dirty = true;
      }
    }
  }

  private async scheduleMemberCheck(): Promise<void> {
    if (!this.membershipDb || !this.ctx.getWebSockets().length) return;
    const deadline = Date.now() + MEMBER_CHECK_MS;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > deadline) await this.ctx.storage.setAlarm(deadline);
  }

  private async checkMember(ws: WebSocket, state: ConnectionState | null): Promise<boolean> {
    if (!this.membershipDb) return true;
    try {
      if (state && !await isSuspended(this.membershipDb, state.userId)) return true;
      ws.close(1008, "account suspended");
    } catch {
      try { ws.close(1011, "membership check failed"); } catch { /* already closed */ }
    }
    return false;
  }

  private async broadcastUpdate(update: Uint8Array, origin: WebSocket): Promise<void> {
    const message = encodeMessage(TAG_UPDATE, update);
    await Promise.all(this.ctx.getWebSockets().filter(ws => ws !== origin).map(async ws => {
      if (await this.checkMember(ws, this.getConnectionState(ws))) this.safeSend(ws, message);
    }));
  }

  private async appendWalWithRetry(update: Uint8Array): Promise<boolean> {
    const key = `${WAL_PREFIX}${String(this.walSeq).padStart(12, "0")}`;
    this.walSeq += 1;
    const copy = new Uint8Array(update);

    for (let attempt = 1; attempt <= MAX_PERSIST_RETRIES; attempt += 1) {
      try {
        await this.ctx.storage.put(key, copy);
        this.walKeys.push(key);
        return true;
      } catch (err) {
        console.error(
          `[YjsRoom] WAL put failed (key=${key}, attempt=${attempt}/${MAX_PERSIST_RETRIES}):`,
          err,
        );
      }
    }
    return false;
  }

  /**
   * Issue 21 Fix: Enforces MAX_PERSIST_DELAY_MS (2s maxWait) so continuous edits
   * cannot push snapshot compaction back indefinitely. Falls back to immediate
   * compaction if alarm scheduling fails.
   */
  private async scheduleCompaction(): Promise<void> {
    const now = Date.now();
    this.dirty = true;
    if (this.firstDirtyAt === null) {
      this.firstDirtyAt = now;
    }

    const maxDeadline = this.firstDirtyAt + MAX_PERSIST_DELAY_MS;
    if (now >= maxDeadline) {
      await this.persistSnapshotWithRetry();
      return;
    }

    const desiredAt = Math.min(now + PERSIST_DELAY_MS, maxDeadline);
    if (this.scheduledAlarmAt !== null && desiredAt <= this.scheduledAlarmAt) {
      return;
    }

    try {
      await this.ctx.storage.setAlarm(desiredAt);
      this.scheduledAlarmAt = desiredAt;
    } catch (err) {
      console.error("[YjsRoom] setAlarm failed; falling back to immediate snapshot:", err);
      await this.persistSnapshotWithRetry();
    }
  }

  private async persistSnapshotWithRetry(): Promise<boolean> {
    const snapshot = Y.encodeStateAsUpdate(this.doc);
    let saved = false;
    for (let attempt = 1; attempt <= MAX_PERSIST_RETRIES; attempt += 1) {
      try {
        await this.ctx.storage.put(SNAPSHOT_KEY, snapshot);
        saved = true;
        break;
      } catch (err) {
        console.error(
          `[YjsRoom] Snapshot persist failed (attempt=${attempt}/${MAX_PERSIST_RETRIES}):`,
          err,
        );
      }
    }

    if (!saved) {
      return false;
    }

    const keysToCompact = this.walKeys.splice(0, this.walKeys.length);
    if (keysToCompact.length > 0 && typeof this.ctx.storage.delete === "function") {
      try {
        await this.ctx.storage.delete(keysToCompact);
      } catch (err) {
        console.error("[YjsRoom] Failed to delete compacted WAL keys:", err);
      }
    }

    this.dirty = false;
    this.firstDirtyAt = null;
    this.scheduledAlarmAt = null;
    return true;
  }

  private getConnectionState(ws: WebSocket): ConnectionState | null {
    try {
      const attachment = ws.deserializeAttachment() as
        | Partial<ConnectionState>
        | null;
      if (
        !attachment ||
        typeof attachment.userId !== "string" ||
        !isRole(attachment.role)
      ) {
        return null;
      }
      return {
        userId: attachment.userId,
        role: attachment.role,
        canWrite: attachment.canWrite === true,
      };
    } catch {
      return null;
    }
  }

  private safeSend(ws: WebSocket, message: Uint8Array): void {
    try {
      ws.send(message);
    } catch {
      // socket closed mid-broadcast
    }
  }
}

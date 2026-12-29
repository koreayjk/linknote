import * as Y from "yjs";
import { describe, expect, it, vi } from "vitest";
import {
  TAG_SYNC_STEP1,
  TAG_SYNC_STEP2,
  TAG_UPDATE,
  decodeMessage,
  encodeMessage,
  type ProtocolMessage,
} from "../src/protocol";
import { YjsRoom } from "../src/yjsRoom";
import { FakeDurableObjectState, FakeWebSocket } from "./helpers";

type ConnectionState = {
  userId: string;
  role: "reader" | "editor" | "admin";
  canWrite: boolean;
};

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function attach(
  ctx: FakeDurableObjectState,
  ws: FakeWebSocket,
  state: ConnectionState,
): void {
  ws.serializeAttachment(state);
  ctx.acceptWebSocket(ws.asWebSocket());
}

function newConnection(
  ctx: FakeDurableObjectState,
  userId: string,
  role: ConnectionState["role"],
): FakeWebSocket {
  const ws = new FakeWebSocket();
  attach(ctx, ws, {
    userId,
    role,
    canWrite: role === "editor" || role === "admin",
  });
  return ws;
}

async function sendStep1(
  room: YjsRoom,
  ws: FakeWebSocket,
  stateVector: Uint8Array,
): Promise<void> {
  await room.webSocketMessage(
    ws.asWebSocket(),
    toArrayBuffer(encodeMessage(TAG_SYNC_STEP1, stateVector)),
  );
}

async function sendUpdate(
  room: YjsRoom,
  ws: FakeWebSocket,
  update: Uint8Array,
): Promise<void> {
  await room.webSocketMessage(
    ws.asWebSocket(),
    toArrayBuffer(encodeMessage(TAG_UPDATE, update)),
  );
}

function newMessagesSince(
  ws: FakeWebSocket,
  start: number,
): ProtocolMessage[] {
  const messages: ProtocolMessage[] = [];
  for (const raw of ws.sent.slice(start)) {
    if (!(raw instanceof Uint8Array)) continue;
    const decoded = decodeMessage(raw);
    if (decoded) messages.push(decoded);
  }
  return messages;
}

async function pullFromServer(
  room: YjsRoom,
  ws: FakeWebSocket,
  doc: Y.Doc,
): Promise<Uint8Array[]> {
  const start = ws.sent.length;
  await sendStep1(room, ws, Y.encodeStateVector(doc));
  const responses = newMessagesSince(ws, start).filter(
    (message) => message.tag === TAG_SYNC_STEP2,
  );
  for (const response of responses) {
    Y.applyUpdate(doc, response.payload);
  }
  return responses.map((response) => response.payload);
}

describe("Yjs delta sync helpers", () => {
  it("converges concurrent edits using state-vector deltas without duplication", () => {
    const base = new Y.Doc();
    base.getText("body").insert(0, "line1\nline2");

    const clientA = new Y.Doc();
    const clientB = new Y.Doc();
    const baseUpdate = Y.encodeStateAsUpdate(base);
    Y.applyUpdate(clientA, baseUpdate);
    Y.applyUpdate(clientB, baseUpdate);

    clientA.getText("body").insert(clientA.getText("body").length, "\nA");
    clientB.getText("body").insert(0, "B\n");

    const deltaForB = Y.encodeStateAsUpdate(
      clientA,
      Y.encodeStateVector(clientB),
    );
    const deltaForA = Y.encodeStateAsUpdate(
      clientB,
      Y.encodeStateVector(clientA),
    );

    Y.applyUpdate(clientB, deltaForB);
    Y.applyUpdate(clientA, deltaForA);

    const textA = clientA.getText("body").toString();
    const textB = clientB.getText("body").toString();
    expect(textA).toBe(textB);
    expect(textA).toContain("A");
    expect(textA).toContain("B");
    expect(textA.split("line1")).toHaveLength(2);
  });
});

describe("YjsRoom Durable Object", () => {
  it("handshakes, broadcasts deltas, and serves state vectors", async () => {
    const ctx = new FakeDurableObjectState();
    const room = new YjsRoom(ctx.asState(), {});
    await room.waitForReady();

    const wsA = newConnection(ctx, "alice", "editor");
    const wsB = newConnection(ctx, "bob", "editor");
    const docA = new Y.Doc();
    const docB = new Y.Doc();

    await pullFromServer(room, wsA, docA);
    await pullFromServer(room, wsB, docB);
    expect(docA.getText("body").toString()).toBe("");

    docA.getText("body").insert(0, "Hello");
    const startA = wsA.sent.length;
    const startB = wsB.sent.length;
    await sendUpdate(room, wsA, Y.encodeStateAsUpdate(docA));

    expect(newMessagesSince(wsA, startA)).toHaveLength(0);
    const broadcastToB = newMessagesSince(wsB, startB);
    expect(broadcastToB).toHaveLength(1);
    expect(broadcastToB[0].tag).toBe(TAG_UPDATE);
    Y.applyUpdate(docB, broadcastToB[0].payload);
    expect(docB.getText("body").toString()).toBe("Hello");

    docB.getText("body").insert(5, " world");
    const startA2 = wsA.sent.length;
    await sendUpdate(room, wsB, Y.encodeStateAsUpdate(docB));
    const broadcastToA = newMessagesSince(wsA, startA2);
    expect(broadcastToA).toHaveLength(1);
    Y.applyUpdate(docA, broadcastToA[0].payload);
    expect(docA.getText("body").toString()).toBe("Hello world");
    expect(docA.getText("body").toString()).toBe(docB.getText("body").toString());

    const wsReader = newConnection(ctx, "reader-user", "reader");
    const docReader = new Y.Doc();
    const [fullState] = await pullFromServer(room, wsReader, docReader);
    expect(fullState).toBeInstanceOf(Uint8Array);
    expect(docReader.getText("body").toString()).toBe("Hello world");
  });

  it("sends only the missing delta for a client state vector", async () => {
    const ctx = new FakeDurableObjectState();
    const room = new YjsRoom(ctx.asState(), {});
    await room.waitForReady();
    const writer = newConnection(ctx, "alice", "editor");

    const docA = new Y.Doc();
    docA.getText("body").insert(0, "first");
    await sendUpdate(room, writer, Y.encodeStateAsUpdate(docA));

    const synced = new Y.Doc();
    await pullFromServer(room, writer, synced);
    expect(synced.getText("body").toString()).toBe("first");

    docA.getText("body").insert(5, " second");
    await sendUpdate(room, writer, Y.encodeStateAsUpdate(docA));
    const fullState = Y.encodeStateAsUpdate(docA);

    const responseStart = writer.sent.length;
    await sendStep1(room, writer, Y.encodeStateVector(synced));
    const responses = newMessagesSince(writer, responseStart).filter(
      (message) => message.tag === TAG_SYNC_STEP2,
    );
    expect(responses).toHaveLength(1);
    Y.applyUpdate(synced, responses[0].payload);
    expect(synced.getText("body").toString()).toBe("first second");
    expect(responses[0].payload.byteLength).toBeLessThan(fullState.byteLength);

    const docB = new Y.Doc();
    await pullFromServer(room, writer, docB);
    expect(docB.getText("body").toString()).toBe("first second");
  });

  it("rejects and closes read-only writers without mutating the document", async () => {
    const ctx = new FakeDurableObjectState();
    const room = new YjsRoom(ctx.asState(), {});
    await room.waitForReady();
    const writer = newConnection(ctx, "alice", "editor");

    const doc = new Y.Doc();
    doc.getText("body").insert(0, "Hello world");
    await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));

    const reader = newConnection(ctx, "bob", "reader");
    const tampered = new Y.Doc();
    Y.applyUpdate(tampered, Y.encodeStateAsUpdate(doc));
    tampered.getText("body").insert(0, "HACK ");

    await sendUpdate(room, reader, Y.encodeStateAsUpdate(tampered));
    expect(reader.closed?.code).toBe(1008);

    const readerStep2 = newConnection(ctx, "carol", "reader");
    await room.webSocketMessage(
      readerStep2.asWebSocket(),
      toArrayBuffer(encodeMessage(TAG_SYNC_STEP2, Y.encodeStateAsUpdate(tampered))),
    );
    expect(readerStep2.closed?.code).toBe(1008);

    const verifier = newConnection(ctx, "dave", "reader");
    const check = new Y.Doc();
    await pullFromServer(room, verifier, check);
    expect(check.getText("body").toString()).toBe("Hello world");
    expect(check.getText("body").toString()).not.toContain("HACK");
  });

  it("persists snapshots via alarms and restores them after hibernation", async () => {
    const ctx = new FakeDurableObjectState();
    const room = new YjsRoom(ctx.asState(), {});
    await room.waitForReady();
    const writer = newConnection(ctx, "alice", "editor");

    const doc = new Y.Doc();
    doc.getText("body").insert(0, "persisted note");
    await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));
    expect(ctx.alarmAt).not.toBeNull();

    await room.alarm();
    const snapshot = ctx.storageMap.get("snapshot");
    expect(snapshot).toBeInstanceOf(Uint8Array);
    expect(ctx.storageMap.has("snapshot")).toBe(true);

    const restoredCtx = new FakeDurableObjectState();
    restoredCtx.storageMap = ctx.storageMap;
    const restoredRoom = new YjsRoom(restoredCtx.asState(), {});
    await restoredRoom.waitForReady();
    const reader = newConnection(restoredCtx, "bob", "reader");
    const restoredDoc = new Y.Doc();
    await pullFromServer(restoredRoom, reader, restoredDoc);
    expect(restoredDoc.getText("body").toString()).toBe("persisted note");
  });

  it("revokes a user's open connections while keeping others alive", async () => {
    const ctx = new FakeDurableObjectState();
    const room = new YjsRoom(ctx.asState(), {});
    await room.waitForReady();
    const wsAlice = newConnection(ctx, "alice", "editor");
    const wsBob = newConnection(ctx, "bob", "editor");

    const res = await room.fetch(
      new Request("https://yjs-room.internal/revoke", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: "alice" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: 1 });
    expect(wsAlice.closed?.code).toBe(1008);
    expect(wsAlice.closed?.reason).toBe("permission revoked");
    expect(wsBob.closed).toBeNull();

    const notUpgrade = await room.fetch(
      new Request("https://yjs-room.internal/connect"),
    );
    expect(notUpgrade.status).toBe(426);
  });

  it("[Medium 21] recovers broadcast updates from durable WAL before snapshot alarm and compacts WAL on alarm", async () => {
    const ctx = new FakeDurableObjectState();
    const room = new YjsRoom(ctx.asState(), {});
    await room.waitForReady();
    const writer = newConnection(ctx, "alice", "editor");

    const doc = new Y.Doc();
    doc.getText("body").insert(0, "before-crash update");
    await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));

    // Snapshot has NOT been compacted yet, but durable WAL entry already exists!
    expect(ctx.storageMap.has("snapshot")).toBe(false);
    const walKeysBefore = [...ctx.storageMap.keys()].filter((k) =>
      k.startsWith("wal:"),
    );
    expect(walKeysBefore.length).toBe(1);

    // Simulate crash & cold restart WITHOUT firing alarm()
    const restartedCtx = new FakeDurableObjectState();
    restartedCtx.storageMap = new Map(ctx.storageMap);
    const restartedRoom = new YjsRoom(restartedCtx.asState(), {});
    await restartedRoom.waitForReady();

    const reader = newConnection(restartedCtx, "bob", "reader");
    const recoveredDoc = new Y.Doc();
    await pullFromServer(restartedRoom, reader, recoveredDoc);
    expect(recoveredDoc.getText("body").toString()).toBe("before-crash update");

    // Firing alarm compacts snapshot and deletes WAL keys
    await restartedRoom.alarm();
    expect(restartedCtx.storageMap.has("snapshot")).toBe(true);
    const walKeysAfter = [...restartedCtx.storageMap.keys()].filter((k) =>
      k.startsWith("wal:"),
    );
    expect(walKeysAfter.length).toBe(0);
  });

  it("[Medium 21] enforces maxWait (2s) under continuous edits and falls back when setAlarm fails", async () => {
    vi.useFakeTimers();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.setSystemTime(10_000);
      const ctx = new FakeDurableObjectState();
      const room = new YjsRoom(ctx.asState(), {});
      await room.waitForReady();
      const writer = newConnection(ctx, "alice", "editor");

      const doc = new Y.Doc();
      // Edit at t=10_000 -> alarm at 10_500 (maxDeadline = 12_000)
      doc.getText("body").insert(0, "a");
      await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));
      expect(ctx.alarmAt).toBe(10_500);

      // Edit at t=11_700 -> desired 12_200 is clamped to maxDeadline 12_000!
      vi.setSystemTime(11_700);
      doc.getText("body").insert(1, "b");
      await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));
      expect(ctx.alarmAt).toBe(12_000);

      // Edit at t=12_000 (reached maxDeadline) -> forces immediate snapshot compaction
      vi.setSystemTime(12_000);
      doc.getText("body").insert(2, "c");
      await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));
      expect(ctx.storageMap.has("snapshot")).toBe(true);
      expect(
        [...ctx.storageMap.keys()].filter((k) => k.startsWith("wal:")),
      ).toHaveLength(0);

      // If setAlarm throws, room logs error and falls back to immediate snapshot persistence
      ctx.storage.setAlarm = async () => {
        throw new Error("alarm quota exceeded");
      };
      vi.setSystemTime(13_000);
      doc.getText("body").insert(3, "d");
      await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));
      expect(errSpy).toHaveBeenCalled();

      const verifyCtx = new FakeDurableObjectState();
      verifyCtx.storageMap = new Map(ctx.storageMap);
      const verifyRoom = new YjsRoom(verifyCtx.asState(), {});
      await verifyRoom.waitForReady();
      const reader = newConnection(verifyCtx, "bob", "reader");
      const verifyDoc = new Y.Doc();
      await pullFromServer(verifyRoom, reader, verifyDoc);
      expect(verifyDoc.getText("body").toString()).toBe("abcd");
    } finally {
      errSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("[High 11] separates read-only handshake: sends STEP2 directly to readers (never STEP1) and streams live updates without closing", async () => {
    const ctx = new FakeDurableObjectState();
    const room = new YjsRoom(ctx.asState(), {});
    await room.waitForReady();
    const writer = newConnection(ctx, "alice", "editor");

    const doc = new Y.Doc();
    doc.getText("body").insert(0, "initial shared body");
    await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));

    // Stub Cloudflare Workers' WebSocketPair & 101 Response so we can exercise room.fetch() in Node
    const originalWsPair = (globalThis as Record<string, unknown>).WebSocketPair;
    const OriginalResponse = globalThis.Response;
    const createdPairs: Array<[FakeWebSocket, FakeWebSocket]> = [];
    class FakeWebSocketPair {
      0: WebSocket;
      1: WebSocket;
      constructor() {
        const client = new FakeWebSocket();
        const server = new FakeWebSocket();
        createdPairs.push([client, server]);
        this[0] = client.asWebSocket();
        this[1] = server.asWebSocket();
      }
    }
    (globalThis as Record<string, unknown>).WebSocketPair = FakeWebSocketPair;
    (globalThis as Record<string, unknown>).Response = class MockWorkerResponse {
      status = 200;
      webSocket?: WebSocket;
      constructor(body: BodyInit | null, init?: ResponseInit & { webSocket?: WebSocket }) {
        if (init?.status === 101) {
          this.status = 101;
          this.webSocket = init.webSocket;
          return;
        }
        return new OriginalResponse(body, init) as unknown as MockWorkerResponse;
      }
    };
    try {
      // Connect read-only user via fetch()
      await room.fetch(
        new Request("https://yjs-room.internal/connect", {
          headers: {
            Upgrade: "websocket",
            "x-user-id": "bob",
            "x-role": "reader",
          },
        }),
      );
      const readerServerSocket = createdPairs[0][1];
      const initialMsgs = newMessagesSince(readerServerSocket, 0);
      expect(initialMsgs).toHaveLength(1);
      // MUST be TAG_SYNC_STEP2 (unidirectional push), NOT TAG_SYNC_STEP1!
      expect(initialMsgs[0].tag).toBe(TAG_SYNC_STEP2);
      expect(readerServerSocket.closed).toBeNull();

      const readerDoc = new Y.Doc();
      Y.applyUpdate(readerDoc, initialMsgs[0].payload);
      expect(readerDoc.getText("body").toString()).toBe("initial shared body");

      // Subsequent writer updates stream live to reader without closing reader
      const beforeBroadcast = readerServerSocket.sent.length;
      doc.getText("body").insert(doc.getText("body").length, " + live");
      await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));
      const updates = newMessagesSince(readerServerSocket, beforeBroadcast);
      expect(updates).toHaveLength(1);
      expect(updates[0].tag).toBe(TAG_UPDATE);
      Y.applyUpdate(readerDoc, updates[0].payload);
      expect(readerDoc.getText("body").toString()).toBe("initial shared body + live");
      expect(readerServerSocket.closed).toBeNull();

      // Contrast: editor connection still receives TAG_SYNC_STEP1 for bidirectional sync
      await room.fetch(
        new Request("https://yjs-room.internal/connect", {
          headers: {
            Upgrade: "websocket",
            "x-user-id": "carol",
            "x-role": "editor",
          },
        }),
      );
      const editorServerSocket = createdPairs[1][1];
      const editorMsgs = newMessagesSince(editorServerSocket, 0);
      expect(editorMsgs).toHaveLength(1);
      expect(editorMsgs[0].tag).toBe(TAG_SYNC_STEP1);
    } finally {
      (globalThis as Record<string, unknown>).WebSocketPair = originalWsPair;
      globalThis.Response = OriginalResponse;
    }
  });
});

it("withholds failed writes from broadcasts and subsequent handshakes", async () => {
  const ctx = new FakeDurableObjectState();
  const room = new YjsRoom(ctx.asState(), {});
  const writer = newConnection(ctx, "alice", "editor");
  const reader = newConnection(ctx, "bob", "reader");
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "saved");
  const saved = Y.encodeStateAsUpdate(doc);
  await sendUpdate(room, writer, saved);
  await sendUpdate(room, writer, saved);
  expect(reader.sent).toHaveLength(1);
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.spyOn(ctx.storage, "put").mockRejectedValue(new Error("offline"));
    doc.getText("body").insert(5, " failed");
    await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));
    expect(writer.closed?.code).toBe(1011);
    expect(reader.sent).toHaveLength(1);
    const read = new Y.Doc();
    await pullFromServer(room, reader, read);
    expect(read.getText("body").toString()).toBe("saved");
  } finally {
    errors.mockRestore();
  }
});

it("stops suspended readers and writers on open sockets, including idle connections", async () => {
  const ctx = new FakeDurableObjectState();
  const idle = newConnection(ctx, "idle", "reader");
  const reader = newConnection(ctx, "reader", "reader");
  const writer = newConnection(ctx, "writer", "editor");
  const active = newConnection(ctx, "active", "editor");
  const suspended = new Set<string>();
  const DB = {
    prepare: () => ({ bind: (id: string) => ({ first: async () => suspended.has(id) ? {} : null }) }),
  } as unknown as D1Database;
  const room = new YjsRoom(ctx.asState(), { DB, ADMIN_EMAILS: "admin@gmail.com" });
  await room.waitForReady();
  expect(ctx.alarmAt).not.toBeNull();
  suspended.add("idle").add("reader").add("writer");

  const doc = new Y.Doc();
  doc.getText("body").insert(0, "blocked update");
  await sendUpdate(room, writer, Y.encodeStateAsUpdate(doc));
  expect(writer.closed?.code).toBe(1008);
  expect(active.sent).toHaveLength(0);

  await sendStep1(room, reader, Y.encodeStateVector(new Y.Doc()));
  expect(reader.closed?.code).toBe(1008);
  expect(reader.sent).toHaveLength(0);

  ctx.alarmAt = null;
  await room.alarm();
  expect(idle.closed?.code).toBe(1008);
  expect(active.closed).toBeNull();
  expect(ctx.alarmAt).not.toBeNull();
  suspended.delete("writer");
  suspended.add("passive");
  const passive = newConnection(ctx, "passive", "reader");
  const reconnected = newConnection(ctx, "writer", "editor");
  await sendUpdate(room, reconnected, Y.encodeStateAsUpdate(doc));
  expect(active.sent).toHaveLength(1);
  expect(idle.sent).toHaveLength(0);
  expect(passive.sent).toHaveLength(0);
  expect(passive.closed?.code).toBe(1008);
});

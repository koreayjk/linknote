import { signToken } from "../src/auth";
import type { Env } from "../src/index";
import type { Role } from "../src/permissions";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

export class FakeD1 {
  members = new Map<string, Role>();
  folders = new Map<
    string,
    { id: string; space_id: string; path: string; created_at: number }
  >();
  documents = new Map<
    string,
    {
      space_id: string;
      folder_id: string | null;
      doc_id: string;
      created_at: number;
      updated_at: number;
    }
  >();
  publishedPages = new Map<
    string,
    {
      slug: string;
      space_id: string;
      doc_id: string;
      title: string;
      markdown: string;
      published_by: string;
      published_at: number;
    }
  >();

  setMember(spaceId: string, userId: string, role: Role): this {
    this.members.set(`${spaceId}\u0000${userId}`, role);
    return this;
  }

  addFolder(spaceId: string, id: string, path: string): this {
    this.folders.set(id, {
      id,
      space_id: spaceId,
      path,
      created_at: Date.now(),
    });
    return this;
  }

  prepare(sql: string): unknown {
    const normalized = normalizeSql(sql);
    return {
      bind: (...args: unknown[]) => ({
        first: async () => this.first(normalized, args),
        run: async () => {
          this.run(normalized, args);
          return { success: true, results: [], meta: {} };
        },
        all: async () => ({
          success: true,
          results: this.all(normalized, args),
          meta: {},
        }),
      }),
    };
  }

  private first(sql: string, args: unknown[]): unknown {
    if (sql.startsWith("SELECT role FROM space_members WHERE space_id = ? AND user_id = ?")) {
      const role = this.members.get(`${String(args[0])}\u0000${String(args[1])}`);
      return role === undefined ? null : { role };
    }
    if (
      sql.startsWith("SELECT id FROM folders WHERE id = ? AND space_id = ?") ||
      sql.startsWith("SELECT id FROM folders WHERE (id = ? OR path = ?) AND space_id = ?")
    ) {
      const isOrPath = sql.includes("OR path = ?");
      const idOrPath = String(args[0]);
      const spaceId = isOrPath ? String(args[2]) : String(args[1]);
      for (const folder of this.folders.values()) {
        if (
          folder.space_id === spaceId &&
          (folder.id === idOrPath || (isOrPath && folder.path === idOrPath))
        ) {
          return { id: folder.id };
        }
      }
      return null;
    }
    if (sql.startsWith("SELECT slug, space_id, doc_id, title, markdown, published_by, published_at FROM published_pages WHERE slug = ?")) {
      return this.publishedPages.get(String(args[0])) ?? null;
    }
    throw new Error(`FakeD1: unsupported first() query: ${sql}`);
  }

  private run(sql: string, args: unknown[]): void {
    if (sql.startsWith("INSERT INTO folders (id, space_id, path, created_at) VALUES (?, ?, ?, ?)")) {
      const [id, spaceId, path, createdAt] = args as [string, string, string, number];
      if (this.folders.has(id)) {
        throw new Error("UNIQUE constraint failed: folders.id");
      }
      for (const folder of this.folders.values()) {
        if (folder.space_id === spaceId && folder.path === path) {
          throw new Error("UNIQUE constraint failed: folders.space_id, folders.path");
        }
      }
      this.folders.set(id, {
        id,
        space_id: spaceId,
        path,
        created_at: createdAt,
      });
      return;
    }
    if (sql.startsWith("INSERT INTO documents (space_id, folder_id, doc_id, created_at, updated_at)")) {
      const [spaceId, folderId, docId, createdAt, updatedAt] = args as [
        string,
        string | null,
        string,
        number,
        number,
      ];
      const key = `${spaceId}\u0000${docId}`;
      const existing = this.documents.get(key);
      if (existing) {
        existing.updated_at = updatedAt;
        if (folderId) existing.folder_id = folderId;
      } else {
        this.documents.set(key, {
          space_id: spaceId,
          folder_id: folderId,
          doc_id: docId,
          created_at: createdAt,
          updated_at: updatedAt,
        });
      }
      return;
    }
    if (sql.startsWith("INSERT INTO published_pages")) {
      const [slug, spaceId, docId, title, markdown, publishedBy, publishedAt] = args as [
        string,
        string,
        string,
        string,
        string,
        string,
        number,
      ];
      this.publishedPages.set(slug, {
        slug,
        space_id: spaceId,
        doc_id: docId,
        title,
        markdown,
        published_by: publishedBy,
        published_at: publishedAt,
      });
      return;
    }
    throw new Error(`FakeD1: unsupported run() query: ${sql}`);
  }

  private all(sql: string, args: unknown[]): unknown[] {
    if (sql.startsWith("SELECT id, path, created_at FROM folders WHERE space_id = ?")) {
      return [...this.folders.values()]
        .filter((folder) => folder.space_id === args[0])
        .sort((a, b) => a.path.localeCompare(b.path));
    }
    throw new Error(`FakeD1: unsupported all() query: ${sql}`);
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

interface StoredObject {
  bytes: Uint8Array;
  size: number;
  httpMetadata: { contentType?: string };
  customMetadata?: Record<string, string>;
  httpEtag: string;
}

export class FakeR2 {
  objects = new Map<string, StoredObject>();
  putCalls: string[] = [];

  async head(key: string): Promise<{ size: number; key: string } | null> {
    const object = this.objects.get(key);
    return object ? { size: object.size, key } : null;
  }

  async get(key: string): Promise<
    | {
        body: Uint8Array;
        size: number;
        httpMetadata: { contentType?: string };
        customMetadata?: Record<string, string>;
        httpEtag: string;
      }
    | null
  > {
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      body: object.bytes,
      size: object.size,
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
      httpEtag: object.httpEtag,
    };
  }

  async put(
    key: string,
    value: Uint8Array | ArrayBuffer | string,
    options?: {
      httpMetadata?: { contentType?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<{ size: number; key: string }> {
    let bytes: Uint8Array;
    if (typeof value === "string") {
      bytes = encoder.encode(value);
    } else if (value instanceof Uint8Array) {
      bytes = new Uint8Array(value);
    } else {
      bytes = new Uint8Array(value);
    }
    this.putCalls.push(key);
    this.objects.set(key, {
      bytes,
      size: bytes.byteLength,
      httpMetadata: options?.httpMetadata ?? {},
      customMetadata: options?.customMetadata,
      httpEtag: `etag-${this.putCalls.length}`,
    });
    return { size: bytes.byteLength, key };
  }

  asR2(): R2Bucket {
    return this as unknown as R2Bucket;
  }
}

export interface CapturedRequest {
  name: string;
  request: Request;
}

export class FakeNamespace {
  captured: CapturedRequest[] = [];

  idFromName(name: string): string {
    return name;
  }

  get(id: string): { fetch: (request: Request) => Promise<Response> } {
    return {
      fetch: async (request: Request) => {
        this.captured.push({ name: id, request });
        const body = JSON.stringify({
          ok: true,
          room: id,
          role: request.headers.get("x-role"),
          canWrite: request.headers.get("x-can-write"),
          userId: request.headers.get("x-user-id"),
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    };
  }

  asNamespace(): DurableObjectNamespace {
    return this as unknown as DurableObjectNamespace;
  }
}

export class FakeWebSocket {
  sent: Array<Uint8Array | string> = [];
  closed: { code: number; reason: string } | null = null;
  readyState = 1;
  private attachment: unknown = null;

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }

  send(data: Uint8Array | string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }

  binaryMessages(): Uint8Array[] {
    return this.sent.filter((m): m is Uint8Array => m instanceof Uint8Array);
  }

  asWebSocket(): WebSocket {
    return this as unknown as WebSocket;
  }
}

export class FakeDurableObjectState {
  storageMap = new Map<string, unknown>();
  websockets: WebSocket[] = [];
  alarmAt: number | null = null;
  storage = {
    get: async (key: string) => this.storageMap.get(key),
    put: async (key: string, value: unknown) => {
      this.storageMap.set(key, value);
    },
    delete: async (keys: string | string[]) => {
      if (Array.isArray(keys)) {
        let deleted = 0;
        for (const k of keys) {
          if (this.storageMap.delete(k)) deleted += 1;
        }
        return deleted;
      }
      return this.storageMap.delete(keys);
    },
    list: async (options?: { prefix?: string }) => {
      const prefix = options?.prefix ?? "";
      const entries = [...this.storageMap.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b));
      return new Map(entries);
    },
    getAlarm: async () => this.alarmAt,
    setAlarm: async (scheduledTime: number) => {
      this.alarmAt = scheduledTime;
    },
    deleteAlarm: async () => {
      this.alarmAt = null;
    },
  };

  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T> {
    return callback();
  }

  acceptWebSocket(ws: WebSocket): void {
    this.websockets.push(ws);
  }

  getWebSockets(): WebSocket[] {
    return this.websockets;
  }

  asState(): DurableObjectState {
    return this as unknown as DurableObjectState;
  }
}

export function makeEnv(options?: {
  members?: Record<string, Record<string, Role>>;
  folders?: Array<{ id: string; spaceId: string; path: string }>;
  maxAttachmentBytes?: string;
}): {
  env: Env;
  db: FakeD1;
  r2: FakeR2;
  rooms: FakeNamespace;
  secret: string;
} {
  const db = new FakeD1();
  const r2 = new FakeR2();
  const rooms = new FakeNamespace();
  const secret = "test-auth-secret";

  for (const [spaceId, members] of Object.entries(options?.members ?? {})) {
    for (const [userId, role] of Object.entries(members)) {
      db.setMember(spaceId, userId, role);
    }
  }
  for (const folder of options?.folders ?? []) {
    db.addFolder(folder.spaceId, folder.id, folder.path);
  }

  const env: Env = {
    YJS_ROOM: rooms.asNamespace(),
    ATTACHMENTS_BUCKET: r2.asR2(),
    DB: db.asD1(),
    AUTH_SECRET: secret,
    MAX_ATTACHMENT_BYTES: options?.maxAttachmentBytes,
  };

  return { env, db, r2, rooms, secret };
}

export async function authHeader(
  userId: string,
  secret: string,
  exp?: number,
): Promise<Record<string, string>> {
  const token = await signToken(
    exp === undefined ? { sub: userId } : { sub: userId, exp },
    secret,
  );
  return { Authorization: `Bearer ${token}` };
}

export function decodeUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

import { enroll, isMember, isSuspended, manageInvites, manageMembers, memberId, membershipConfigured } from "./membership";
import { googleIdentity } from "./google";
import {
  DEFAULT_MAX_ATTACHMENT_BYTES,
  attachmentDedupKey,
  isValidSha256Hex,
  sha256Hex,
} from "./attachments";
import {
  extractBearerToken,
  generateSixDigitCode,
  signEmailChallenge,
  signToken,
  signSignup,
  verifySignup,
  signWsTicket,
  verifyEmailChallenge,
  verifyToken,
  verifyWsTicket,
} from "./auth";
import {
  addGroupMember,
  createFolder,
  createGroup,
  createInviteLink,
  ensureFolder,
  ensureSpace,
  folderBelongsToSpace,
  getInviteLink,
  getPublishedPage,
  getSpaceRole,
  listFolderGroupPermissions,
  joinSpaceMember,
  listFolders,
  listGroups,
  registerDocument,
  resolveFolderId,
  setFolderGroupPermission,
  upsertPublishedPage,
  upsertSpaceMember,
} from "./db";
import { canManageMembers, canRead, canWrite, isRole, type Role } from "./permissions";
import { YjsRoom } from "./yjsRoom";

export { YjsRoom };

export interface Env {
  YJS_ROOM: DurableObjectNamespace;
  ATTACHMENTS_BUCKET: R2Bucket;
  DB: D1Database;
  AUTH_SECRET: string;
  MEMBER_EMAILS?: string;
  ADMIN_EMAILS?: string;
  GOOGLE_WEB_ID?: string;
  GOOGLE_WEB_SECRET?: string;
  GOOGLE_WEB_REDIRECT?: string;
  GOOGLE_DESKTOP_ID?: string;
  GOOGLE_DESKTOP_SECRET?: string;
  MAX_ATTACHMENT_BYTES?: string;
  /** Must be explicitly `"true"` (local `.dev.vars`) to allow passwordless `/auth/quick-login`. */
  ALLOW_DEV_QUICK_LOGIN?: string;
  /** Private service binding. POST /send-code with {email, code, expiresAt}. */
  LOGIN_MAILER?: Fetcher;
}

function json(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function maxAttachmentBytes(value: string | undefined): number {
  const parsed = value ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_MAX_ATTACHMENT_BYTES;
}

export async function handleRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);
  const segments = url.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

  if (url.pathname === "/auth/google" && request.method === "POST") {
    if (!env.AUTH_SECRET || !(env.ADMIN_EMAILS || env.MEMBER_EMAILS)) return json({ error: "회원 설정을 확인해 주세요." }, 503);
    const identity = await googleIdentity(request, env).catch(() => null);
    if (!identity) return json({ error: "Google 인증 실패. Gmail 또는 Workspace 계정을 사용해 주세요." }, 401);
    if (await isSuspended(env.DB, await memberId(identity.email))) return suspended();
    if (!await isMember(env, identity.email)) {
      if (!env.ADMIN_EMAILS) return memberDenied();
      return json({
        signupToken: await signSignup(identity.email, env.AUTH_SECRET),
        email: identity.email, displayName: identity.name, drive: identity.drive,
      }, 202, { "cache-control": "no-store" });
    }
    return provisionVerifiedUserSession(env, identity.email, identity.name, identity.drive);
  }

  if (url.pathname === "/auth/signup" && request.method === "POST") {
    const body = await request.json<{ signupToken?: string; code?: string; displayName?: string }>().catch(() => null);
    const proof = typeof body?.signupToken === "string" && await verifySignup(body.signupToken, env.AUTH_SECRET);
    if (!proof || !env.ADMIN_EMAILS) return json({ error: "Google 인증이 만료되었습니다. 다시 로그인해 주세요." }, 401);
    if (await isSuspended(env.DB, await memberId(proof.sub))) return suspended();
    if (!await enroll(env, proof.sub, body?.code)) {
      return json({ error: "초대 코드가 올바르지 않거나 만료·취소·소진되었습니다." }, 403);
    }
    return provisionVerifiedUserSession(env, proof.sub, body?.displayName);
  }

  if (segments.length === 1 && segments[0] === "health" && request.method === "GET") {
    return json({ ok: true });
  }

  if (segments.length === 2 && segments[0] === "p" && request.method === "GET") {
    return handlePublicPage(env, segments[1]);
  }

  if (
    segments.length === 2 &&
    segments[0] === "auth" &&
    segments[1] === "request-code" &&
    request.method === "POST"
  ) {
    return handleRequestEmailCode(request, env);
  }

  if (
    segments.length === 2 &&
    segments[0] === "auth" &&
    segments[1] === "verify-code" &&
    request.method === "POST"
  ) {
    return handleVerifyEmailCode(request, env);
  }

  if (
    segments.length === 2 &&
    segments[0] === "auth" &&
    segments[1] === "quick-login" &&
    request.method === "POST"
  ) {
    return handleQuickLogin(request, env);
  }

  const isWsUpgrade =
    request.headers.get("Upgrade")?.toLowerCase() === "websocket";
  const isDocWsRoute =
    segments[0] === "spaces" &&
    segments.length === 7 &&
    segments[2] === "folders" &&
    segments[4] === "documents" &&
    segments[6] === "ws";
  const isManifestWsRoute =
    segments[0] === "spaces" &&
    segments.length === 4 &&
    segments[2] === "manifest" &&
    segments[3] === "ws";

  // Issue 06 Fix: Reject long-lived Bearer tokens in URL query strings.
  // WebSocket upgrades authenticate via Authorization header OR a short-lived
  // single-use `?ticket=` issued by `POST .../ws-ticket`.
  const bearerToken = extractBearerToken(request.headers.get("Authorization"));
  let authSub: string | null = null;
  let authEmail = "";
  let ticketRole: Role | null = null;

  if (bearerToken) {
    const verified = await verifyToken(bearerToken, env.AUTH_SECRET);
    if (verified && (!membershipConfigured(env) || await isMember(env, verified.email ?? ""))) {
      authEmail = verified.email ?? "";
      authSub = verified.sub;
    }
  } else if (isWsUpgrade && (isDocWsRoute || isManifestWsRoute)) {
    const ticket = url.searchParams.get("ticket")?.trim() || null;
    if (ticket) {
      const expected = isManifestWsRoute
        ? {
            spaceId: segments[1],
            folderId: "__manifest__",
            docId: "__manifest__",
          }
        : {
            spaceId: segments[1],
            folderId: segments[3],
            docId: segments[5],
          };
      const verifiedTicket = await verifyWsTicket(ticket, env.AUTH_SECRET, expected);
      if (verifiedTicket) {
        authSub = verifiedTicket.sub;
        ticketRole = verifiedTicket.role;
      }
    }
  }

  if (!authSub) {
    return json({ error: "unauthorized" }, 401, {
      "www-authenticate": "Bearer",
    });
  }

  if (membershipConfigured(env) && await isSuspended(env.DB, authSub)) return suspended();

  if (segments.length === 1 && segments[0] === "members") {
    return manageMembers(request, env, authEmail);
  }

  if (segments[0] === "signup-invites" && segments.length <= 2) {
    return manageInvites(request, env, authEmail, segments[1]);
  }

  if (
    segments.length === 3 &&
    segments[0] === "invites" &&
    segments[2] === "join" &&
    request.method === "POST"
  ) {
    return handleJoinInvite(env, segments[1], authSub);
  }

  if (segments.length === 1 && segments[0] === "spaces" && request.method === "POST") {
    return handleCreateTeamSpace(request, env, authSub);
  }

  if (segments[0] !== "spaces" || segments.length < 3) {
    return json({ error: "not found" }, 404);
  }

  const spaceId = segments[1];
  const rest = segments.slice(2);

  // Legacy quick-login granted all accounts admin here. Quarantine until reviewed.
  if (spaceId === "team-space") return json({ error: "legacy space requires review" }, 403);
  const dbRole = await getSpaceRole(env.DB, spaceId, authSub);
  const role = dbRole;
  if (!role || !canRead(role)) {
    return json({ error: "forbidden" }, 403);
  }
  // If connected via a ticket, never escalate above either the ticket role or current DB role.
  const effectiveRole: Role =
    ticketRole === "reader" ? "reader" : role;

  if (rest.length === 1 && rest[0] === "folders") {
    return handleFolders(request, env, spaceId, effectiveRole);
  }

  if (rest.length === 1 && rest[0] === "groups") {
    return handleGroups(request, env, spaceId, effectiveRole);
  }

  if (rest.length === 1 && rest[0] === "invites") {
    return handleCreateInvite(request, env, spaceId, effectiveRole, authSub);
  }

  if (rest.length === 3 && rest[0] === "folders" && rest[2] === "permissions") {
    return handleFolderPermissions(request, env, spaceId, rest[1], effectiveRole);
  }

  if (rest.length === 1 && rest[0] === "publish") {
    return handlePublish(request, env, spaceId, effectiveRole, authSub);
  }

  if (rest[0] === "attachments") {
    return handleAttachments(request, env, spaceId, rest, effectiveRole, authSub, url);
  }

  if (rest.length === 2 && rest[0] === "manifest" && rest[1] === "ws-ticket") {
    return handleIssueManifestWsTicket(request, env, spaceId, effectiveRole, authSub);
  }

  if (rest.length === 2 && rest[0] === "manifest" && rest[1] === "ws") {
    return handleManifestWebSocket(request, env, spaceId, effectiveRole, authSub);
  }

  if (
    rest.length === 5 &&
    rest[0] === "folders" &&
    rest[2] === "documents" &&
    rest[4] === "ws-ticket"
  ) {
    return handleIssueWsTicket(
      request,
      env,
      spaceId,
      rest[1],
      rest[3],
      effectiveRole,
      authSub,
    );
  }

  if (
    rest.length === 5 &&
    rest[0] === "folders" &&
    rest[2] === "documents" &&
    rest[4] === "ws"
  ) {
    return handleDocumentWebSocket(
      request,
      env,
      spaceId,
      rest[1],
      rest[3],
      effectiveRole,
      authSub,
    );
  }

  return json({ error: "not found" }, 404);
}

async function handleIssueManifestWsTicket(
  request: Request,
  env: Env,
  spaceId: string,
  role: Role,
  userId: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }
  const { ticket, payload } = await signWsTicket(
    {
      sub: userId,
      spaceId,
      folderId: "__manifest__",
      docId: "__manifest__",
      role,
    },
    env.AUTH_SECRET,
  );
  return json(
    {
      ticket,
      expiresAt: payload.exp * 1000,
      role: payload.role,
    },
    200,
    { "cache-control": "no-store" },
  );
}

async function handleManifestWebSocket(
  request: Request,
  env: Env,
  spaceId: string,
  role: Role,
  userId: string,
): Promise<Response> {
  if (request.method !== "GET") {
    return json({ error: "method not allowed" }, 405);
  }
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return json({ error: "expected websocket upgrade" }, 426);
  }
  const writable = canWrite(role);
  const roomId = env.YJS_ROOM.idFromName(`${spaceId}:__manifest__`);
  const stub = env.YJS_ROOM.get(roomId);

  const doUrl = new URL("https://yjs-room.internal/connect");
  doUrl.searchParams.set("spaceId", spaceId);
  doUrl.searchParams.set("folderId", "__manifest__");
  doUrl.searchParams.set("docId", "__manifest__");

  const headers = new Headers();
  headers.set("Upgrade", "websocket");
  headers.set("x-user-id", userId);
  headers.set("x-role", role);
  headers.set("x-can-write", writable ? "1" : "0");
  headers.set("x-space-id", spaceId);
  headers.set("x-folder-id", "__manifest__");
  headers.set("x-doc-id", "__manifest__");

  return stub.fetch(new Request(doUrl.toString(), { method: "GET", headers }));
}

async function handleIssueWsTicket(
  request: Request,
  env: Env,
  spaceId: string,
  folderId: string,
  docId: string,
  role: Role,
  userId: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }
  if (!(await folderBelongsToSpace(env.DB, spaceId, folderId))) {
    return json({ error: "folder not found in space" }, 404);
  }

  const { ticket, payload } = await signWsTicket(
    {
      sub: userId,
      spaceId,
      folderId,
      docId,
      role,
    },
    env.AUTH_SECRET,
  );
  return json(
    {
      ticket,
      expiresAt: payload.exp * 1000,
      role: payload.role,
    },
    200,
    { "cache-control": "no-store" },
  );
}

async function handleFolders(
  request: Request,
  env: Env,
  spaceId: string,
  role: Role,
): Promise<Response> {
  if (request.method === "GET") {
    const folders = await listFolders(env.DB, spaceId);
    return json({ folders });
  }

  if (request.method === "POST") {
    if (!canWrite(role)) {
      return json({ error: "read-only" }, 403);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid json" }, 400);
    }
    if (typeof body !== "object" || body === null) {
      return json({ error: "invalid json" }, 400);
    }
    const candidate = body as { id?: unknown; path?: unknown };
    const path = typeof candidate.path === "string" ? candidate.path.trim() : "";
    if (!path) {
      return json({ error: "path is required" }, 400);
    }
    const folderId =
      typeof candidate.id === "string" && candidate.id.trim().length > 0
        ? candidate.id.trim()
        : crypto.randomUUID();

    try {
      await createFolder(env.DB, spaceId, folderId, path, Date.now());
    } catch {
      return json({ error: "folder already exists" }, 409);
    }
    return json({ folder: { id: folderId, spaceId, path } }, 201);
  }

  return json({ error: "method not allowed" }, 405);
}

async function handleAttachments(
  request: Request,
  env: Env,
  spaceId: string,
  rest: string[],
  role: Role,
  userId: string,
  url: URL,
): Promise<Response> {
  if (rest.length === 1 && request.method === "POST") {
    if (!canWrite(role)) {
      return json({ error: "read-only" }, 403);
    }

    const folderId = url.searchParams.get("folderId");
    if (folderId && !(await folderBelongsToSpace(env.DB, spaceId, folderId))) {
      return json({ error: "folder not found in space" }, 404);
    }

    const limit = maxAttachmentBytes(env.MAX_ATTACHMENT_BYTES);
    const contentLength = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(contentLength) && contentLength > limit) {
      return json({ error: "attachment too large" }, 413);
    }

    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > limit) {
      return json({ error: "attachment too large" }, 413);
    }

    const sha256 = await sha256Hex(bytes);
    const declared = url.searchParams.get("sha256") ?? request.headers.get("x-content-sha256");
    if (declared !== null && declared.length > 0) {
      const normalized = declared.toLowerCase();
      if (!isValidSha256Hex(normalized) || normalized !== sha256) {
        return json({ error: "sha256 mismatch" }, 400);
      }
    }

    const key = attachmentDedupKey(spaceId, sha256);
    const existing = await env.ATTACHMENTS_BUCKET.head(key);
    if (existing) {
      return json({
        key,
        sha256,
        size: existing.size,
        deduplicated: true,
      });
    }

    const contentType =
      request.headers.get("content-type") ?? "application/octet-stream";
    await env.ATTACHMENTS_BUCKET.put(key, bytes, {
      httpMetadata: { contentType },
      customMetadata: { sha256, spaceId, uploadedBy: userId },
    });
    return json(
      {
        key,
        sha256,
        size: bytes.byteLength,
        deduplicated: false,
      },
      201,
    );
  }

  if (rest.length === 2 && request.method === "GET") {
    const sha256 = rest[1].toLowerCase();
    if (!isValidSha256Hex(sha256)) {
      return json({ error: "invalid sha256" }, 400);
    }

    const key = attachmentDedupKey(spaceId, sha256);
    const object = await env.ATTACHMENTS_BUCKET.get(key);
    if (!object) {
      return json({ error: "attachment not found" }, 404);
    }

    const headers = new Headers();
    headers.set(
      "content-type",
      object.httpMetadata?.contentType ?? "application/octet-stream",
    );
    headers.set("content-length", String(object.size));
    headers.set("x-content-sha256", sha256);
    headers.set("etag", object.httpEtag);
    headers.set("cache-control", "private, no-store");
    return new Response(object.body, { status: 200, headers });
  }

  return json({ error: "not found" }, 404);
}

async function handleDocumentWebSocket(
  request: Request,
  env: Env,
  spaceId: string,
  folderId: string,
  docId: string,
  role: Role,
  userId: string,
): Promise<Response> {
  if (request.method !== "GET") {
    return json({ error: "method not allowed" }, 405);
  }
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return json({ error: "expected websocket upgrade" }, 426);
  }
  const resolvedFolderId = await resolveFolderId(env.DB, spaceId, folderId);
  if (!resolvedFolderId) {
    return json({ error: "folder not found in space" }, 404);
  }

  const writable = canWrite(role);
  if (writable) {
    await registerDocument(env.DB, spaceId, resolvedFolderId, docId, Date.now());
  }

  const roomId = env.YJS_ROOM.idFromName(`${spaceId}:${docId}`);
  const stub = env.YJS_ROOM.get(roomId);

  const doUrl = new URL("https://yjs-room.internal/connect");
  doUrl.searchParams.set("spaceId", spaceId);
  doUrl.searchParams.set("folderId", folderId);
  doUrl.searchParams.set("docId", docId);

  const headers = new Headers();
  headers.set("Upgrade", "websocket");
  headers.set("x-user-id", userId);
  headers.set("x-role", role);
  headers.set("x-can-write", writable ? "1" : "0");
  headers.set("x-space-id", spaceId);
  headers.set("x-folder-id", folderId);
  headers.set("x-doc-id", docId);

  return stub.fetch(
    new Request(doUrl.toString(), { method: "GET", headers }),
  );
}

function withCors(response: Response, request: Request): Response {
  if (response.status === 101) return response;
  const origin = request.headers.get("Origin") || "*";
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  headers.set("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), request);
    }
    const res = await handleRequest(request, env);
    return withCors(res, request);
  },
};

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderMarkdownAsHtml(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    if (line.startsWith("### ")) {
      out.push(`<h3>${escapeHtml(line.slice(4))}</h3>`);
    } else if (line.startsWith("## ")) {
      out.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
    } else if (line.startsWith("# ")) {
      out.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
    } else if (line.startsWith("> ")) {
      out.push(`<blockquote>${escapeHtml(line.slice(2))}</blockquote>`);
    } else if (line.startsWith("- [x] ") || line.startsWith("- [X] ")) {
      out.push(`<p>&#9745; ${escapeHtml(line.slice(6))}</p>`);
    } else if (line.startsWith("- [ ] ")) {
      out.push(`<p>&#9744; ${escapeHtml(line.slice(6))}</p>`);
    } else if (line.startsWith("- ")) {
      out.push(`<p>&bull; ${escapeHtml(line.slice(2))}</p>`);
    } else {
      out.push(`<p>${escapeHtml(line)}</p>`);
    }
  }
  return out.join("\n");
}

async function handlePublish(
  request: Request,
  env: Env,
  spaceId: string,
  role: Role,
  userId: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }
  if (!canWrite(role)) {
    return json({ error: "read-only" }, 403);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid json" }, 400);
  }
  if (typeof body !== "object" || body === null) {
    return json({ error: "invalid json" }, 400);
  }

  const candidate = body as {
    docId?: unknown;
    title?: unknown;
    markdown?: unknown;
    slug?: unknown;
  };
  const docId = typeof candidate.docId === "string" ? candidate.docId.trim() : "";
  const title = typeof candidate.title === "string" ? candidate.title.trim() : "";
  const markdown = typeof candidate.markdown === "string" ? candidate.markdown : "";
  if (!docId || !title) {
    return json({ error: "docId and title are required" }, 400);
  }

  const rawSlug =
    typeof candidate.slug === "string" && candidate.slug.trim().length > 0
      ? candidate.slug.trim()
      : `${spaceId}-${docId}`;
  const slug = rawSlug.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80);

  const now = Date.now();
  await upsertPublishedPage(env.DB, {
    slug,
    space_id: spaceId,
    doc_id: docId,
    title,
    markdown,
    published_by: userId,
    published_at: now,
  });

  return json({ slug, url: `/p/${slug}`, publishedAt: now }, 201);
}

async function handlePublicPage(env: Env, rawSlug: string): Promise<Response> {
  const slug = rawSlug.trim();
  const page = slug ? await getPublishedPage(env.DB, slug) : null;
  if (!page) {
    return new Response("Not Found", { status: 404 });
  }

  const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(page.title)} · LinkNote</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif; background: #ffffff; color: #191919; margin: 0; padding: 2.5rem 1.25rem; line-height: 1.75; }
    main { max-width: 720px; margin: 0 auto; }
    h1, h2, h3 { color: #191919; letter-spacing: -0.02em; }
    blockquote { border-left: 3px solid #2383e2; margin: 1rem 0; padding-left: 1rem; color: #5f5e5b; }
    .meta { font-size: 0.8rem; color: #8f8e8a; margin-bottom: 2rem; border-bottom: 1px solid #eaeae6; padding-bottom: 0.75rem; }
  </style>
</head>
<body>
  <main>
    <div class="meta">LinkNote 읽기 전용 공유 페이지 · ${escapeHtml(page.title)}</div>
    ${renderMarkdownAsHtml(page.markdown)}
  </main>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
      "cache-control": "public, max-age=60",
    },
  });
}

function isDevQuickLoginEnabled(env: Env, request: Request): boolean {
  return env.ALLOW_DEV_QUICK_LOGIN === "true" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname);
}

function suspended() {
  return json({ error: "이용이 정지된 계정입니다. 선교회 관리자에게 문의해 주세요." }, 403);
}

function memberDenied() {
  return json({ error: "처음 가입할 때는 Google 로그인 후 선교회 초대 코드를 입력해 주세요." }, 403);
}

async function provisionVerifiedUserSession(
  env: Env,
  email: string,
  rawDisplayName?: unknown,
  drive?: { accessToken: string; expiresIn: number },
): Promise<Response> {
  const userId = await memberId(email);
  if (membershipConfigured(env) && await isSuspended(env.DB, userId)) return suspended();
  const emailHash = userId.slice("user-".length);
  const personalSpaceId = `personal-${emailHash}`;
  const ownedTeamSpaceId = `team-${emailHash}`;

  const nowMs = Date.now();
  await ensureSpace(env.DB, personalSpaceId, `${email} 개인 공간`, nowMs);
  await upsertSpaceMember(env.DB, personalSpaceId, userId, "admin");
  // H-01 Fix: Never grant automatic admin on a global shared "team-space".
  // Provision an isolated user-owned team space; other users can join ONLY via invite link.
  await ensureSpace(env.DB, ownedTeamSpaceId, `${email} 팀 공간`, nowMs);
  await upsertSpaceMember(env.DB, ownedTeamSpaceId, userId, "admin");

  for (const folderName of ["root", "회의록", "계획", "프로젝트", "자료", "Inbox"]) {
    await ensureFolder(env.DB, personalSpaceId, folderName, folderName, nowMs);
    await ensureFolder(env.DB, ownedTeamSpaceId, folderName, folderName, nowMs);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const token = await signToken(
    { sub: userId, email, iat: nowSec, exp: nowSec + 60 * 60 * 24 * 30 },
    env.AUTH_SECRET,
  );

  return json({
    userId,
    email,
    displayName:
      typeof rawDisplayName === "string" && rawDisplayName.trim()
        ? rawDisplayName.trim()
        : email.split("@")[0],
    personalSpaceId,
    ownedTeamSpaceId,
    token,
    drive,
  }, 200, { "cache-control": "no-store" });
}

async function handleRequestEmailCode(request: Request, env: Env): Promise<Response> {
  let body: { email?: unknown };
  try {
    body = (await request.json()) as { email?: unknown };
  } catch {
    return json({ error: "invalid json" }, 400);
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "valid email required" }, 400);
  }

  const local = isDevQuickLoginEnabled(env, request);
  if (!env.AUTH_SECRET || (!local && !env.LOGIN_MAILER)) {
    return json({ error: "email verification unavailable" }, 503);
  }
  if (!local && !await isMember(env, email)) return memberDenied();
  if (membershipConfigured(env) && await isSuspended(env.DB, await memberId(email))) return suspended();
  const code = generateSixDigitCode();
  const { challengeToken, expiresAt } = await signEmailChallenge(
    { email, code },
    env.AUTH_SECRET,
  );

  const emailHash = await sha256Hex(new TextEncoder().encode(email));
  const tokenHash = await sha256Hex(new TextEncoder().encode(challengeToken));
  const issued = await env.DB.prepare(`
    INSERT INTO login_challenges(email_hash, token_hash, requested_at, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(email_hash) DO UPDATE SET token_hash=excluded.token_hash,
      requested_at=excluded.requested_at, expires_at=excluded.expires_at, attempts=0, consumed=0
    WHERE requested_at <= excluded.requested_at - 60000
  `).bind(emailHash, tokenHash, Date.now(), expiresAt).run();
  if (!issued.meta.changes) return json({ error: "retry later" }, 429);
  if (!local) {
    const sent = await env.LOGIN_MAILER!.fetch("https://mailer/send-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code, expiresAt }),
    }).catch(() => null);
    if (!sent?.ok) return json({ error: "email delivery failed" }, 503);
  }
  return json(
    {
      challengeToken,
      expiresAt,
      // Expose code ONLY in explicit local dev mode (never in production)
      ...(local ? { devCode: code } : {}),
    },
    200,
    { "cache-control": "no-store" },
  );
}

async function handleVerifyEmailCode(request: Request, env: Env): Promise<Response> {
  let body: {
    email?: unknown;
    code?: unknown;
    challengeToken?: unknown;
    displayName?: unknown;
  };
  try {
    body = (await request.json()) as {
      email?: unknown;
      code?: unknown;
      challengeToken?: unknown;
      displayName?: unknown;
    };
  } catch {
    return json({ error: "invalid json" }, 400);
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const challengeToken =
    typeof body.challengeToken === "string" ? body.challengeToken.trim() : "";

  if (!email || !code || !challengeToken) {
    return json({ error: "email, code, and challengeToken are required" }, 400);
  }

  const emailHash = await sha256Hex(new TextEncoder().encode(email));
  const tokenHash = await sha256Hex(new TextEncoder().encode(challengeToken));
  if (!isDevQuickLoginEnabled(env, request) && !await isMember(env, email)) return memberDenied();
  if (membershipConfigured(env) && await isSuspended(env.DB, await memberId(email))) return suspended();
  const attempt = await env.DB.prepare(`
    UPDATE login_challenges SET attempts=attempts+1
    WHERE email_hash=? AND token_hash=? AND expires_at>? AND consumed=0 AND attempts<5
  `).bind(emailHash, tokenHash, Date.now()).run();
  if (!attempt.meta.changes) return json({ error: "invalid or expired verification code" }, 401);
  const verified = await verifyEmailChallenge(
    { challengeToken, email, code },
    env.AUTH_SECRET,
  );
  if (!verified) {
    return json({ error: "invalid or expired verification code" }, 401);
  }

  const consumed = await env.DB.prepare(`
    UPDATE login_challenges SET consumed=1
    WHERE email_hash=? AND token_hash=? AND expires_at>? AND consumed=0
  `).bind(emailHash, tokenHash, Date.now()).run();
  if (!consumed.meta.changes) return json({ error: "verification code already used" }, 401);
  return provisionVerifiedUserSession(env, email, body.displayName);
}

async function handleQuickLogin(request: Request, env: Env): Promise<Response> {
  // H-01 Fix: Disable unverified quick-login unless ALLOW_DEV_QUICK_LOGIN === "true"
  if (!isDevQuickLoginEnabled(env, request)) {
    return json(
      {
        error: "quick-login disabled; email verification required",
        code: "EMAIL_VERIFICATION_REQUIRED",
      },
      403,
    );
  }

  let body: { email?: unknown; displayName?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; displayName?: unknown };
  } catch {
    return json({ error: "invalid json" }, 400);
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "valid email required" }, 400);
  }

  return provisionVerifiedUserSession(env, email, body.displayName);
}

async function handleCreateTeamSpace(
  request: Request,
  env: Env,
  userId: string,
): Promise<Response> {
  let body: { name?: unknown };
  try {
    body = (await request.json()) as { name?: unknown };
  } catch {
    return json({ error: "invalid json" }, 400);
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) {
    return json({ error: "space name required" }, 400);
  }
  const spaceId = `team-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const nowMs = Date.now();
  await ensureSpace(env.DB, spaceId, name, nowMs);
  await upsertSpaceMember(env.DB, spaceId, userId, "admin");
  await ensureFolder(env.DB, spaceId, "root", "root", nowMs);
  return json({ space: { id: spaceId, name, role: "admin" } }, 201);
}

async function handleGroups(
  request: Request,
  env: Env,
  spaceId: string,
  role: Role,
): Promise<Response> {
  if (request.method === "GET") {
    const groups = await listGroups(env.DB, spaceId);
    return json({ groups });
  }
  if (request.method === "POST") {
    if (!canManageMembers(role)) {
      return json({ error: "admin role required to manage groups" }, 403);
    }
    let body: { name?: unknown };
    try {
      body = (await request.json()) as { name?: unknown };
    } catch {
      return json({ error: "invalid json" }, 400);
    }
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return json({ error: "group name required" }, 400);
    const id = `grp-${crypto.randomUUID().slice(0, 8)}`;
    await createGroup(env.DB, id, spaceId, name, Date.now());
    return json({ group: { id, space_id: spaceId, name } }, 201);
  }
  return json({ error: "method not allowed" }, 405);
}

async function handleCreateInvite(
  request: Request,
  env: Env,
  spaceId: string,
  role: Role,
  userId: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }
  if (!canManageMembers(role)) {
    return json({ error: "admin role required to create invite links" }, 403);
  }
  let body: { role?: unknown; groupId?: unknown; ttlDays?: unknown };
  try {
    body = (await request.json()) as { role?: unknown; groupId?: unknown; ttlDays?: unknown };
  } catch {
    return json({ error: "invalid json" }, 400);
  }
  const inviteRole: Role =
    typeof body.role === "string" && isRole(body.role) ? body.role : "reader";
  const groupId =
    typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
  if (groupId && !(await listGroups(env.DB, spaceId)).some(group => group.id === groupId)) {
    return json({ error: "group not found in space" }, 404);
  }
  const ttlDays =
    typeof body.ttlDays === "number" && body.ttlDays > 0 && body.ttlDays <= 365
      ? body.ttlDays
      : 14;
  const now = Date.now();
  const code = crypto.randomUUID().replace(/-/g, "").slice(0, 12);

  await createInviteLink(env.DB, {
    code,
    space_id: spaceId,
    group_id: groupId,
    role: inviteRole,
    created_by: userId,
    expires_at: now + ttlDays * 86_400_000,
    created_at: now,
  });

  const url = env.GOOGLE_WEB_REDIRECT
    ? new URL("/?invite=" + encodeURIComponent(code), env.GOOGLE_WEB_REDIRECT).href : undefined;
  return json({ code, spaceId, groupId, role: inviteRole, url }, 201);
}

async function handleJoinInvite(
  env: Env,
  code: string,
  userId: string,
): Promise<Response> {
  const invite = await getInviteLink(env.DB, code);
  if (!invite) {
    return json({ error: "invite not found" }, 404);
  }
  if (invite.space_id === "team-space") return json({ error: "legacy space requires review" }, 403);
  if (invite.expires_at && invite.expires_at < Date.now()) {
    return json({ error: "invite expired" }, 410);
  }
  if (invite.group_id && !(await listGroups(env.DB, invite.space_id)).some(group => group.id === invite.group_id)) {
    return json({ error: "group not found in space" }, 404);
  }
  await joinSpaceMember(env.DB, invite.space_id, userId, invite.role);
  if (invite.group_id) {
    await addGroupMember(env.DB, invite.group_id, userId);
  }
  return json({
    joined: true,
    spaceId: invite.space_id,
    groupId: invite.group_id,
    role: await getSpaceRole(env.DB, invite.space_id, userId),
  });
}

async function handleFolderPermissions(
  request: Request,
  env: Env,
  spaceId: string,
  folderId: string,
  role: Role,
): Promise<Response> {
  if (request.method === "GET") {
    const permissions = await listFolderGroupPermissions(env.DB, spaceId, folderId);
    return json({ permissions });
  }
  if (request.method === "PUT") {
    if (!canManageMembers(role)) {
      return json({ error: "admin role required to modify folder permissions" }, 403);
    }
    let body: { groupId?: unknown; role?: unknown };
    try {
      body = (await request.json()) as { groupId?: unknown; role?: unknown };
    } catch {
      return json({ error: "invalid json" }, 400);
    }
    const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
    const nextRole = body.role === "none" ? "none" : typeof body.role === "string" && isRole(body.role) ? body.role : null;
    if (!groupId || !nextRole) {
      return json({ error: "groupId and valid role required" }, 400);
    }
    if (!(await listGroups(env.DB, spaceId)).some(group => group.id === groupId)) {
      return json({ error: "group not found in space" }, 404);
    }
    await setFolderGroupPermission(env.DB, spaceId, folderId, groupId, nextRole);
    return json({ ok: true, groupId, role: nextRole });
  }
  return json({ error: "method not allowed" }, 405);
}

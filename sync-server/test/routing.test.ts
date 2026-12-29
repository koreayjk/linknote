import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/index";
import { authHeader, makeEnv } from "./helpers";

const GOLDEN_SHA =
  "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

function setupEnv(maxAttachmentBytes?: string) {
  return makeEnv({
    members: {
      "space-a": {
        alice: "editor",
        bob: "reader",
        carol: "admin",
      },
      "space-b": {
        alice: "editor",
      },
    },
    folders: [
      { id: "folder-a", spaceId: "space-a", path: "notes" },
      { id: "folder-b", spaceId: "space-b", path: "notes" },
    ],
    maxAttachmentBytes,
  });
}

describe("worker routing and permission enforcement", () => {
  it("serves health without auth", async () => {
    const { env } = setupEnv();
    const res = await handleRequest(new Request("https://sync.test/health"), env);
    expect(res.status).toBe(200);
    expect(await res.clone().json()).toEqual({ ok: true });
  });

  it("rejects missing, invalid, and expired tokens", async () => {
    const { env, secret } = setupEnv();
    const url = "https://sync.test/spaces/space-a/folders";

    expect((await handleRequest(new Request(url), env)).status).toBe(401);
    expect(
      (
        await handleRequest(
          new Request(url, { headers: { Authorization: "Bearer nope" } }),
          env,
        )
      ).status,
    ).toBe(401);

    const expired = await authHeader("alice", secret, 1);
    expect(
      (await handleRequest(new Request(url, { headers: expired }), env)).status,
    ).toBe(401);
  });

  it("rejects non-members of a space", async () => {
    const { env, secret } = setupEnv();
    const res = await handleRequest(
      new Request("https://sync.test/spaces/space-a/folders", {
        headers: await authHeader("mallory", secret),
      }),
      env,
    );
    expect(res.status).toBe(403);
  });

  it("allows readers to list folders but blocks folder creation", async () => {
    const { env, secret, db } = setupEnv();
    const headers = await authHeader("bob", secret);

    const listRes = await handleRequest(
      new Request("https://sync.test/spaces/space-a/folders", { headers }),
      env,
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      folders: Array<{ id: string; path: string }>;
    };
    expect(listBody.folders).toEqual([
      expect.objectContaining({ id: "folder-a", path: "notes" }),
    ]);

    const createRes = await handleRequest(
      new Request("https://sync.test/spaces/space-a/folders", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ id: "new-folder", path: "notes/team" }),
      }),
      env,
    );
    expect(createRes.status).toBe(403);
    expect(db.folders.has("new-folder")).toBe(false);
  });

  it("allows editors to create folders and rejects duplicates", async () => {
    const { env, secret } = setupEnv();
    const headers = await authHeader("alice", secret);

    const createRes = await handleRequest(
      new Request("https://sync.test/spaces/space-a/folders", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ id: "folder-new", path: "notes/team" }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);

    const dupRes = await handleRequest(
      new Request("https://sync.test/spaces/space-a/folders", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ id: "folder-new", path: "notes/team" }),
      }),
      env,
    );
    expect(dupRes.status).toBe(409);
  });

  it("forwards websocket upgrades to a per-document Durable Object with role headers", async () => {
    const { env, secret, rooms, db } = setupEnv();
    const wsUrl =
      "https://sync.test/spaces/space-a/folders/folder-a/documents/doc-1/ws";

    const editorRes = await handleRequest(
      new Request(wsUrl, {
        headers: {
          ...(await authHeader("alice", secret)),
          Upgrade: "websocket",
        },
      }),
      env,
    );
    expect(editorRes.status).toBe(200);
    expect(rooms.captured).toHaveLength(1);
    expect(rooms.captured[0].name).toBe("space-a:doc-1");
    expect(rooms.captured[0].request.headers.get("x-user-id")).toBe("alice");
    expect(rooms.captured[0].request.headers.get("x-role")).toBe("editor");
    expect(rooms.captured[0].request.headers.get("x-can-write")).toBe("1");

    const readerRes = await handleRequest(
      new Request(wsUrl, {
        headers: {
          ...(await authHeader("bob", secret)),
          Upgrade: "websocket",
        },
      }),
      env,
    );
    expect(readerRes.status).toBe(200);
    expect(rooms.captured[1].request.headers.get("x-role")).toBe("reader");
    expect(rooms.captured[1].request.headers.get("x-can-write")).toBe("0");

    const body = (await editorRes.json()) as { room: string };
    expect(body.room).toBe("space-a:doc-1");
    expect(db.documents.size).toBe(1);
  });

  it("registers a document only once across concurrent device connections", async () => {
    const { env, secret, db } = setupEnv();
    const headers = {
      ...(await authHeader("alice", secret)),
      Upgrade: "websocket",
    };
    const wsUrl =
      "https://sync.test/spaces/space-a/folders/folder-a/documents/doc-shared/ws";

    await Promise.all([
      handleRequest(new Request(wsUrl, { headers }), env),
      handleRequest(new Request(wsUrl, { headers }), env),
    ]);

    expect(db.documents.size).toBe(1);
    expect(
      db.documents.get("space-a\u0000doc-shared")?.doc_id,
    ).toBe("doc-shared");
  });

  it("rejects non-upgrade requests and folders outside the space", async () => {
    const { env, secret } = setupEnv();
    const headers = await authHeader("alice", secret);

    const noUpgrade = await handleRequest(
      new Request(
        "https://sync.test/spaces/space-a/folders/folder-a/documents/doc-1/ws",
        { headers },
      ),
      env,
    );
    expect(noUpgrade.status).toBe(426);

    const wrongSpace = await handleRequest(
      new Request(
        "https://sync.test/spaces/space-b/folders/folder-a/documents/doc-1/ws",
        { headers: { ...headers, Upgrade: "websocket" } },
      ),
      env,
    );
    expect(wrongSpace.status).toBe(404);
  });

  it("blocks read-only members from uploading and scopes folders to the space", async () => {
    const { env, secret, r2 } = setupEnv();
    const readerUpload = await handleRequest(
      new Request("https://sync.test/spaces/space-a/attachments", {
        method: "POST",
        headers: {
          ...(await authHeader("bob", secret)),
          "content-type": "text/plain",
        },
        body: "hello",
      }),
      env,
    );
    expect(readerUpload.status).toBe(403);
    expect(r2.putCalls).toHaveLength(0);

    const editorWrongFolder = await handleRequest(
      new Request(
        "https://sync.test/spaces/space-b/attachments?folderId=folder-a",
        {
          method: "POST",
          headers: {
            ...(await authHeader("alice", secret)),
            "content-type": "text/plain",
          },
          body: "hello",
        },
      ),
      env,
    );
    expect(editorWrongFolder.status).toBe(404);
    expect(r2.putCalls).toHaveLength(0);
  });

  it("deduplicates attachments by SHA-256 inside a space and isolates spaces", async () => {
    const { env, secret, r2 } = setupEnv();
    const aliceHeaders = await authHeader("alice", secret);

    const first = await handleRequest(
      new Request("https://sync.test/spaces/space-a/attachments", {
        method: "POST",
        headers: { ...aliceHeaders, "content-type": "text/plain" },
        body: "hello",
      }),
      env,
    );
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      key: string;
      sha256: string;
      size: number;
      deduplicated: boolean;
    };
    expect(firstBody).toEqual({
      key: `spaces/space-a/attachments/${GOLDEN_SHA}`,
      sha256: GOLDEN_SHA,
      size: 5,
      deduplicated: false,
    });
    expect(r2.putCalls).toEqual([`spaces/space-a/attachments/${GOLDEN_SHA}`]);

    const duplicate = await handleRequest(
      new Request("https://sync.test/spaces/space-a/attachments", {
        method: "POST",
        headers: { ...aliceHeaders, "content-type": "text/plain" },
        body: "hello",
      }),
      env,
    );
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toEqual({
      key: `spaces/space-a/attachments/${GOLDEN_SHA}`,
      sha256: GOLDEN_SHA,
      size: 5,
      deduplicated: true,
    });
    expect(r2.putCalls).toHaveLength(1);

    const otherSpace = await handleRequest(
      new Request("https://sync.test/spaces/space-b/attachments", {
        method: "POST",
        headers: { ...aliceHeaders, "content-type": "text/plain" },
        body: "hello",
      }),
      env,
    );
    expect(otherSpace.status).toBe(201);
    expect(((await otherSpace.json()) as { deduplicated: boolean }).deduplicated).toBe(false);
    expect(r2.putCalls).toHaveLength(2);
    expect(r2.putCalls[1]).toBe(`spaces/space-b/attachments/${GOLDEN_SHA}`);
  });

  it("verifies declared hashes, size limits, and downloads with membership checks", async () => {
    const { env, secret, r2 } = setupEnv("4");
    const aliceHeaders = await authHeader("alice", secret);

    const tooLarge = await handleRequest(
      new Request("https://sync.test/spaces/space-a/attachments", {
        method: "POST",
        headers: aliceHeaders,
        body: "hello",
      }),
      env,
    );
    expect(tooLarge.status).toBe(413);
    expect(r2.putCalls).toHaveLength(0);

    const mismatch = await handleRequest(
      new Request("https://sync.test/spaces/space-a/attachments", {
        method: "POST",
        headers: { ...aliceHeaders, "x-content-sha256": "a".repeat(64) },
        body: "hi",
      }),
      env,
    );
    expect(mismatch.status).toBe(400);
    expect(r2.putCalls).toHaveLength(0);

    const upload = await handleRequest(
      new Request("https://sync.test/spaces/space-a/attachments", {
        method: "POST",
        headers: {
          ...aliceHeaders,
          "content-type": "text/plain",
          "x-content-sha256":
            "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4",
        },
        body: "hi",
      }),
      env,
    );
    expect(upload.status).toBe(201);

    const bobHeaders = await authHeader("bob", secret);
    const download = await handleRequest(
      new Request(
        `https://sync.test/spaces/space-a/attachments/8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4`,
        { headers: bobHeaders },
      ),
      env,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("text/plain");
    expect(download.headers.get("x-content-sha256")).toBe(
      "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4",
    );
    expect(await download.text()).toBe("hi");

    const outsider = await handleRequest(
      new Request(
        `https://sync.test/spaces/space-a/attachments/8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4`,
        { headers: await authHeader("mallory", secret) },
      ),
      env,
    );
    expect(outsider.status).toBe(403);

    const missing = await handleRequest(
      new Request(
        `https://sync.test/spaces/space-a/attachments/${"0".repeat(64)}`,
        { headers: bobHeaders },
      ),
      env,
    );
    expect(missing.status).toBe(404);

    const invalidSha = await handleRequest(
      new Request("https://sync.test/spaces/space-a/attachments/not-a-sha", {
        headers: bobHeaders,
      }),
      env,
    );
    expect(invalidSha.status).toBe(400);
  });

  it("[High 06] rejects long-lived ?token= in WS URL and enforces single-use short-lived ?ticket=", async () => {
    const { env, secret } = setupEnv();
    const aliceHeaders = await authHeader("alice", secret);
    const rawToken = aliceHeaders.Authorization.replace(/^Bearer\s+/i, "");

    // Non-WebSocket HTTP request with ?token=... must be rejected
    const httpAttempt = await handleRequest(
      new Request(`https://sync.test/spaces/space-a/folders?token=${encodeURIComponent(rawToken)}`),
      env,
    );
    expect(httpAttempt.status).toBe(401);

    // Long-lived ?token=... in WebSocket URL must ALSO be rejected!
    const rawWsTokenAttempt = await handleRequest(
      new Request(
        `https://sync.test/spaces/space-a/folders/folder-a/documents/doc-ws/ws?token=${encodeURIComponent(rawToken)}`,
        { headers: { Upgrade: "websocket" } },
      ),
      env,
    );
    expect(rawWsTokenAttempt.status).toBe(401);

    // Exchange Bearer header for a short-lived one-time WS ticket
    const ticketRes = await handleRequest(
      new Request(
        "https://sync.test/spaces/space-a/folders/folder-a/documents/doc-ws/ws-ticket",
        { method: "POST", headers: aliceHeaders },
      ),
      env,
    );
    expect(ticketRes.status).toBe(200);
    const ticketBody = (await ticketRes.json()) as {
      ticket: string;
      expiresAt: number;
      role: string;
    };
    expect(ticketBody.ticket).toBeTruthy();
    expect(ticketBody.role).toBe("editor");

    // Ticket works ONCE for the exact scoped document
    const firstUpgrade = await handleRequest(
      new Request(
        `https://sync.test/spaces/space-a/folders/folder-a/documents/doc-ws/ws?ticket=${encodeURIComponent(ticketBody.ticket)}`,
        { headers: { Upgrade: "websocket" } },
      ),
      env,
    );
    expect(firstUpgrade.status).toBe(200);

    // Replaying the same one-time ticket MUST be rejected (401)!
    const replayUpgrade = await handleRequest(
      new Request(
        `https://sync.test/spaces/space-a/folders/folder-a/documents/doc-ws/ws?ticket=${encodeURIComponent(ticketBody.ticket)}`,
        { headers: { Upgrade: "websocket" } },
      ),
      env,
    );
    expect(replayUpgrade.status).toBe(401);
  });

  it("publishes read-only pages for writers and serves XSS-safe public HTML", async () => {
    const { env, secret } = setupEnv();
    const bobHeaders = await authHeader("bob", secret);
    const aliceHeaders = await authHeader("alice", secret);

    // Reader cannot publish
    const readerAttempt = await handleRequest(
      new Request("https://sync.test/spaces/space-a/publish", {
        method: "POST",
        headers: { ...bobHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          docId: "doc-1",
          title: "금요 기도회",
          markdown: "# 금요 기도회\n\n본문",
        }),
      }),
      env,
    );
    expect(readerAttempt.status).toBe(403);

    // Editor can publish with XSS payload in markdown/title
    const publishRes = await handleRequest(
      new Request("https://sync.test/spaces/space-a/publish", {
        method: "POST",
        headers: { ...aliceHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          docId: "doc-1",
          slug: "prayer-2026",
          title: "금요 기도회 <script>alert(1)</script>",
          markdown: "# 안내\n\n<script>xss()</script> 기도제목",
        }),
      }),
      env,
    );
    expect(publishRes.status).toBe(201);
    const pubJson = (await publishRes.json()) as { slug: string; url: string };
    expect(pubJson.url).toBe("/p/prayer-2026");

    // Public viewer fetches without Bearer auth
    const publicRes = await handleRequest(
      new Request("https://sync.test/p/prayer-2026"),
      env,
    );
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers.get("content-type")).toContain("text/html");
    const html = await publicRes.text();
    expect(html).toContain("금요 기도회");
    expect(html).toContain("기도제목");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

it("requires administrators for group, invite and ACL changes", async () => {
  const { env, secret } = setupEnv();
  const headers = await authHeader("alice", secret);
  for (const path of ["groups", "invites", "folders/folder-a/permissions"]) {
    const request = new Request(`https://sync.test/spaces/space-a/${path}`, {
      method: path.endsWith("permissions") ? "PUT" : "POST",
      headers,
      body: JSON.stringify({ name: "test", role: "admin" }),
    });
    expect((await handleRequest(request, env)).status).toBe(403);
  }
});

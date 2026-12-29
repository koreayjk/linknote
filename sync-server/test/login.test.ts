import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { handleRequest } from "../src/index";
import { resetUsedTicketsForTest, signSignup, signToken, verifyToken } from "../src/auth";
import { makeEnv } from "./helpers";
import { memberId } from "../src/membership";

function setupDatabase(env: ReturnType<typeof makeEnv>["env"]) {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0001_init", "0002_accounts_groups_invites", "0003_login_challenges", "0004_membership", "0005_member_suspensions"]) {
    db.exec(readFileSync(`migrations/${name}.sql`, "utf8"));
  }
  env.DB = {
    prepare: (query: string) => ({
      all: async () => ({ results: db.prepare(query).all() }),
      bind: (...params: (string | number)[]) => ({
        first: async () => db.prepare(query).get(...params) ?? null,
        all: async () => ({ results: db.prepare(query).all(...params) }),
        run: async () => ({ meta: db.prepare(query).run(...params) }),
      }),
    }),
  } as unknown as D1Database;
  return db;
}

it("requires delivery, limits attempts, consumes the code across isolates and isolates team admins", async () => {
  const { env, secret } = makeEnv();
  const db = setupDatabase(env);
  const email = "owner@example.org";
  const post = (route: string, data = {}) => handleRequest(new Request(`https://sync.test/auth/${route}`, {
    method: "POST", body: JSON.stringify({ email, ...data }),
  }), env);
  env.ALLOW_DEV_QUICK_LOGIN = "true";
  expect((await post("quick-login")).status).toBe(403);
  expect((await post("request-code")).status).toBe(503);
  let code = "";
  env.LOGIN_MAILER = {
    fetch: async (_url: string, init: { body: string }) => {
      const message = JSON.parse(init.body);
      expect(message.email).toBe(email);
      code = message.code;
      return new Response("ok");
    },
  } as unknown as Fetcher;
  env.MEMBER_EMAILS = email;
  expect((await post("request-code", { email: "other@example.org" })).status).toBe(403);
  const challenge = await (await post("request-code")).json<{challengeToken:string}>();
  expect(challenge).not.toHaveProperty("devCode");
  expect(code).toMatch(/^\d{6}$/);
  expect(await verifyToken(challenge.challengeToken, secret)).toBeNull();
  expect((await post("request-code")).status).toBe(429);
  expect((await post("verify-code", { ...challenge, code: "wrong" })).status).toBe(401);
  const result = await post("verify-code", { ...challenge, code });
  expect(result.status).toBe(200);
  const session = await result.json<{token:string; userId:string; ownedTeamSpaceId:string}>();
  expect((await verifyToken(session.token, secret))?.sub).toBe(session.userId);
  expect(session.ownedTeamSpaceId).not.toBe("team-space");
  expect(db.prepare("SELECT * FROM space_members WHERE space_id='team-space'").all()).toHaveLength(0);
  resetUsedTicketsForTest();
  expect((await post("verify-code", { ...challenge, code })).status).toBe(401);
  db.close();
});

it("accepts only a verified Google member for the configured redirect and rechecks membership", async () => {
  const { env } = makeEnv();
  const db = setupDatabase(env);
  env.MEMBER_EMAILS = "Owner@gmail.com";
  env.GOOGLE_WEB_ID = "client";
  env.GOOGLE_WEB_SECRET = "secret";
  env.GOOGLE_WEB_REDIRECT = "https://app.test/google-callback.html";
  const post = (redirectUri = env.GOOGLE_WEB_REDIRECT) => handleRequest(new Request("https://sync.test/auth/google", {
    method: "POST", body: JSON.stringify({ code: "code", verifier: "a".repeat(43), redirectUri }),
  }), env);
  let email = "other@gmail.com";
  let verified = true;
  const upstream = vi.fn(async (url: string) => url.endsWith("/token")
    ? Response.json({ access_token: "drive-only", expires_in: 3600, scope: "https://www.googleapis.com/auth/drive.file" })
    : Response.json({ email, email_verified: verified }));
  vi.stubGlobal("fetch", upstream);
  try {
    expect((await post("https://unknown.test")).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
    expect((await post()).status).toBe(403);
    email = "owner@gmail.com";
    verified = false;
    expect((await post()).status).toBe(401);
    verified = true;
    const response = await post();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const data = await response.json<{ email: string; drive: { accessToken: string }; token: string }>();
    expect(data.email).toBe(email);
    expect(data.drive.accessToken).toBe("drive-only");
    env.MEMBER_EMAILS = "another@gmail.com";
    const blocked = await handleRequest(new Request("https://sync.test/spaces", {
      method: "POST", headers: { Authorization: "Bearer " + data.token },
    }), env);
    expect(blocked.status).toBe(401);
  } finally {
    db.close();
    vi.unstubAllGlobals();
  }
});

it("enrolls verified users by admin invite, enforcing expiry, revocation and capacity", async () => {
  const { env } = makeEnv();
  const db = setupDatabase(env);
  env.ADMIN_EMAILS = "admin@gmail.com";
  env.GOOGLE_WEB_ID = "client";
  env.GOOGLE_WEB_SECRET = "secret";
  env.GOOGLE_WEB_REDIRECT = "https://app.test/google-callback.html";
  let email = env.ADMIN_EMAILS;
  vi.stubGlobal("fetch", async (url: string) => url.endsWith("/token")
    ? Response.json({ access_token: "drive", scope: "openid" })
    : Response.json({ email, email_verified: true }));
  const call = (path: string, token = "", body?: object, method = "POST") =>
    handleRequest(new Request("https://sync.test/" + path, {
      method, headers: { Authorization: "Bearer " + token }, body: JSON.stringify(body),
    }), env);
  const google = () => call("auth/google", "", {
    code: "auth", verifier: "b".repeat(43), redirectUri: env.GOOGLE_WEB_REDIRECT,
  });
  const issue = async (token: string) => (await call("signup-invites", token))
    .json<{code: string; id: string; link: string}>();
  try {
    const admin = await (await google()).json<{token: string}>();
    const invite = await issue(admin.token);
    expect(invite.link).toBe("https://app.test/#signup=" + invite.code);
    email = "member@gmail.com";
    const pending = await (await google()).json<{ signupToken: string }>();
    expect(pending).not.toHaveProperty("token");
    expect((await call("signup-invites", pending.signupToken)).status).toBe(401);
    const join = (code: string) => call("auth/signup", "", { signupToken: pending.signupToken, code });
    expect((await join("bad")).status).toBe(403);
    const cancelled = await issue(admin.token);
    await call("signup-invites/" + cancelled.id, admin.token, undefined, "DELETE");
    expect((await join(cancelled.code)).status).toBe(403);
    const expired = await issue(admin.token);
    db.prepare("UPDATE signup_invites SET expires_at = 0 WHERE id = ?").run(expired.id);
    expect((await join(expired.code)).status).toBe(403);
    db.prepare("UPDATE signup_invites SET max_uses = 1 WHERE id = ?").run(invite.id);
    const joined = await (await join(invite.code)).json<{token: string; email: string}>();
    expect(joined.email).toBe(email);
    expect((await call("signup-invites", joined.token)).status).toBe(403);
    expect((await google()).status).toBe(200);
    expect((await join(invite.code)).status).toBe(200);
    const list = await (await call("signup-invites", admin.token, undefined, "GET")).json();
    expect(list).toMatchObject([{ id: invite.id, uses: 1 }]);
    expect(JSON.stringify(list)).not.toContain(invite.code);
    email = "next@gmail.com";
    const next = await (await google()).json<{signupToken: string}>();
    expect((await call("auth/signup", "", { signupToken: next.signupToken, code: invite.code })).status).toBe(403);
  } finally {
    db.close();
    vi.unstubAllGlobals();
  }
});

it("keeps existing space roles and blocks suspended members until restored", async () => {
  const { env } = makeEnv();
  const db = setupDatabase(env);
  const adminEmail = "admin@gmail.com";
  const email = "member@gmail.com";
  env.ADMIN_EMAILS = adminEmail;
  env.MEMBER_EMAILS = email;
  env.LOGIN_MAILER = { fetch: vi.fn() } as unknown as Fetcher;
  const admin = await signToken({ sub: await memberId(adminEmail), email: adminEmail }, env.AUTH_SECRET);
  const id = await memberId(email);
  const member = await signToken({ sub: id, email }, env.AUTH_SECRET);
  const send = (path: string, method: string, token: string, body?: object, extra?: HeadersInit) => {
    const headers = new Headers(extra);
    if (token) headers.set("Authorization", "Bearer " + token);
    return handleRequest(new Request("https://sync.test/" + path, {
      method, headers, body: JSON.stringify(body),
    }), env);
  };
  try {
    db.prepare("INSERT INTO spaces(id, name, created_at) VALUES ('shared','Shared',0)").run();
    db.prepare("INSERT INTO space_members(space_id,user_id,role) VALUES ('shared',?,'admin')").run(id);
    db.prepare("INSERT INTO invite_links(code,space_id,role,created_by,created_at) VALUES ('low','shared','reader','u',0)").run();
    const join = () => send("invites/low/join", "POST", member);
    expect(await (await join()).json()).toMatchObject({ role: "admin" });
    expect(db.prepare("SELECT role FROM space_members WHERE user_id = ?").get(id)).toMatchObject({ role: "admin" });
    db.prepare("UPDATE space_members SET role = 'reader' WHERE user_id = ?").run(id);
    db.prepare("UPDATE invite_links SET role = 'editor' WHERE code = 'low'").run();
    expect(await (await join()).json()).toMatchObject({ role: "reader" });
    db.prepare("UPDATE space_members SET role = 'admin' WHERE user_id = ?").run(id);
    const ticket = await (await send("spaces/shared/manifest/ws-ticket", "POST", member)).json<{ ticket: string }>();
    const change = (suspended: boolean) => send("members", "PUT", admin, { email, suspended });
    expect((await send("members", "PUT", member, { email, suspended: true })).status).toBe(403);
    expect((await send("members", "PUT", admin, { email: adminEmail, suspended: true })).status).toBe(403);
    expect((await change(true)).status).toBe(200);
    expect(await (await send("members", "GET", admin)).json()).toEqual([{ email, suspended: true }]);
    expect((await send("auth/request-code", "POST", "", { email })).status).toBe(403);
    const signupToken = await signSignup(email, env.AUTH_SECRET);
    expect((await send("auth/signup", "POST", "", { signupToken, code: "0123456789abcdef" })).status).toBe(403);
    expect((await join()).status).toBe(403);
    expect((await send("spaces/shared/manifest/ws?ticket=" + ticket.ticket, "GET", "", undefined, {
      Upgrade: "websocket",
    })).status).toBe(403);
    expect((await change(false)).status).toBe(200);
    expect(await (await join()).json()).toMatchObject({ role: "admin" });
  } finally {
    db.close();
  }
});

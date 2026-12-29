import { sha256Hex } from "./attachments";
import type { Env } from "./index";

function listed(list: string | undefined, email: string) {
  return !!email && !!list?.toLowerCase().split(/[,\s]+/).includes(email);
}

export function isAdmin(env: Env, email: string) {
  return listed(env.ADMIN_EMAILS, email);
}

export async function isMember(env: Env, email: string) {
  if (isAdmin(env, email) || listed(env.MEMBER_EMAILS, email)) return true;
  if (!email || !env.ADMIN_EMAILS) return false;
  return !!await env.DB.prepare("SELECT 1 FROM app_members WHERE email = ?").bind(email).first();
}

export function membershipConfigured(env: Pick<Env, "ADMIN_EMAILS" | "MEMBER_EMAILS">) {
  return env.ADMIN_EMAILS !== undefined || env.MEMBER_EMAILS !== undefined;
}

export async function memberId(email: string) {
  const hash = await sha256Hex(new TextEncoder().encode(email));
  return "user-" + hash.slice(0, 12);
}

export async function isSuspended(db: D1Database, userId: string) {
  return !!await db.prepare("SELECT 1 FROM member_suspensions WHERE user_id = ?").bind(userId).first();
}

export async function manageMembers(request: Request, env: Env, actor: string): Promise<Response> {
  const reply = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: { "cache-control": "no-store" } });
  if (!isAdmin(env, actor)) return reply({ error: "관리자 권한이 필요합니다." }, 403);
  if (request.method === "GET") {
    const [members, suspensions] = await Promise.all([
      env.DB.prepare("SELECT email FROM app_members").all<{ email: string }>(),
      env.DB.prepare("SELECT email FROM member_suspensions").all<{ email: string }>(),
    ]);
    const emails = new Set([
      ...members.results.map(row => row.email),
      ...(env.MEMBER_EMAILS ?? "").toLowerCase().split(/[,\s]+/).filter(Boolean),
    ]);
    const suspended = new Set(suspensions.results.map(row => row.email));
    return reply([...emails].filter(email => !isAdmin(env, email)).sort()
      .map(email => ({ email, suspended: suspended.has(email) })));
  }
  if (request.method !== "PUT") return reply({ error: "method not allowed" }, 405);

  const input = await request.json<{ email?: unknown; suspended?: unknown }>().catch(() => null);
  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!email || typeof input?.suspended !== "boolean") return reply({ error: "회원과 상태를 확인해 주세요." }, 400);
  if (isAdmin(env, email)) return reply({ error: "관리자 계정은 여기에서 정지할 수 없습니다." }, 403);
  if (!await isMember(env, email)) return reply({ error: "회원을 찾을 수 없습니다." }, 404);
  const id = await memberId(email);
  if (input.suspended) {
    await env.DB.prepare("INSERT OR IGNORE INTO member_suspensions(user_id, email, suspended_at) VALUES (?, ?, ?)")
      .bind(id, email, Date.now()).run();
  } else {
    await env.DB.prepare("DELETE FROM member_suspensions WHERE user_id = ?").bind(id).run();
  }
  return reply({ email, suspended: input.suspended });
}

const hashCode = (code: string) => sha256Hex(new TextEncoder().encode(code));

export async function enroll(env: Env, email: string, raw: unknown) {
  if (await isMember(env, email)) return true;
  if (typeof raw !== "string" || !/^[a-f0-9]{16}$/i.test(raw)) return false;
  const now = Date.now();
  // Capacity and uniqueness are enforced in the same SQLite write.
  const result = await env.DB.prepare(`
    INSERT OR IGNORE INTO app_members(email, invite_id, joined_at)
    SELECT ?, i.id, ? FROM signup_invites i
    WHERE i.code_hash = ? AND i.revoked_at IS NULL AND i.expires_at > ?
      AND (SELECT COUNT(*) FROM app_members WHERE invite_id = i.id) < i.max_uses
  `).bind(email, now, await hashCode(raw.toLowerCase()), now).run();
  return !!result.meta.changes || await isMember(env, email);
}

export async function manageInvites(request: Request, env: Env, email: string, id?: string) {
  const reply = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: { "cache-control": "no-store" } });
  if (!isAdmin(env, email)) return reply({ error: "관리자 권한이 필요합니다." }, 403);
  if (request.method === "POST" && !id) {
    const code = Array.from(crypto.getRandomValues(new Uint8Array(8)),
      byte => byte.toString(16).padStart(2, "0")).join("");
    const inviteId = crypto.randomUUID();
    const expiresAt = Date.now() + 7 * 86400000;
    await env.DB.prepare(`
      INSERT INTO signup_invites(id, code_hash, created_by, expires_at, max_uses)
      VALUES (?, ?, ?, ?, 100)
    `).bind(inviteId, await hashCode(code), email, expiresAt).run();
    const link = env.GOOGLE_WEB_REDIRECT
      ? new URL("/#signup=" + code, env.GOOGLE_WEB_REDIRECT).href : undefined;
    return reply({ id: inviteId, code, link, expiresAt, uses: 0, maxUses: 100 });
  }
  if (request.method === "GET" && !id) {
    const rows = await env.DB.prepare(`
      SELECT i.id, i.expires_at AS expiresAt, i.max_uses AS maxUses,
        (SELECT COUNT(*) FROM app_members WHERE invite_id = i.id) AS uses
      FROM signup_invites i WHERE i.revoked_at IS NULL AND i.expires_at > ?
      ORDER BY i.expires_at DESC
    `).bind(Date.now()).all();
    return reply(rows.results);
  }
  if (request.method === "DELETE" && id) {
    await env.DB.prepare("UPDATE signup_invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .bind(Date.now(), id).run();
    return reply({ ok: true });
  }
  return reply({ error: "invalid request" }, 400);
}

import type { Role } from "./permissions";

const encoder = new TextEncoder();

export interface AuthPayload {
  email?: string;
  sub: string;
  exp?: number;
  iat?: number;
  purpose?: string;
}

export interface WsTicketPayload {
  sub: string;
  purpose: "ws-ticket";
  spaceId: string;
  folderId: string;
  docId: string;
  role: Role;
  jti: string;
  iat: number;
  exp: number;
}

export interface EmailChallengePayload {
  purpose: "email-challenge";
  email: string;
  codeHash: string;
  jti: string;
  iat: number;
  exp: number;
}

const DEFAULT_WS_TICKET_TTL_SECONDS = 30;
const DEFAULT_EMAIL_CHALLENGE_TTL_SECONDS = 300;
const usedTicketJtis = new Map<string, number>();

export function resetUsedTicketsForTest(): void {
  usedTicketJtis.clear();
}

function pruneExpiredTickets(nowSeconds: number): void {
  for (const [jti, exp] of usedTicketJtis) {
    if (exp <= nowSeconds) {
      usedTicketJtis.delete(jti);
    }
  }
}

export function consumeTicketJti(
  jti: string,
  expSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  pruneExpiredTickets(nowSeconds);
  if (usedTicketJtis.has(jti)) {
    return false;
  }
  usedTicketJtis.set(jti, expSeconds);
  return true;
}

export function redactUrlSecrets(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of ["token", "ticket", "auth", "authorization"]) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, "[REDACTED]");
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/([?&](?:token|ticket|auth)=)[^&]+/gi, "$1[REDACTED]");
  }
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string): Uint8Array | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const padLength = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + "=".repeat(padLength));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function hmacSha256(data: string, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return new Uint8Array(signature);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function signToken(payload: AuthPayload, secret: string): Promise<string> {
  return signPayload({ ...payload, purpose: "session-v2" }, secret);
}

export function signSignup(email: string, secret: string) {
  return signPayload({ sub: email, purpose: "signup", exp: Math.floor(Date.now() / 1000) + 600 }, secret);
}

async function signPayload(payload: AuthPayload, secret: string) {
  const payloadPart = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacSha256(payloadPart, secret);
  return `${payloadPart}.${base64UrlEncode(signature)}`;
}

export async function verifyToken(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<AuthPayload | null> {
  return verifyPayload(token, secret, nowSeconds, "session-v2");
}

export function verifySignup(token: string, secret: string) {
  return verifyPayload(token, secret, Math.floor(Date.now() / 1000), "signup");
}

async function verifyPayload(token: string, secret: string, nowSeconds: number, purpose: string): Promise<AuthPayload | null> {
  if (!secret) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadPart, signaturePart] = parts;
  if (!payloadPart || !signaturePart) return null;

  const providedSignature = base64UrlDecode(signaturePart);
  if (!providedSignature) return null;

  const expectedSignature = await hmacSha256(payloadPart, secret);
  if (!timingSafeEqual(providedSignature, expectedSignature)) return null;

  const payloadBytes = base64UrlDecode(payloadPart);
  if (!payloadBytes) return null;

  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(payloadBytes));
    if (typeof parsed !== "object" || parsed === null) return null;
    const candidate = parsed as Partial<AuthPayload>;
    if (typeof candidate.sub !== "string" || candidate.sub.length === 0) return null;
    // Sessions minted before ownership verification must be renewed.
    if (candidate.purpose !== purpose) return null;
    if (candidate.exp !== undefined) {
      if (typeof candidate.exp !== "number" || !Number.isFinite(candidate.exp)) return null;
      if (candidate.exp <= nowSeconds) return null;
    }
    return candidate as AuthPayload;
  } catch {
    return null;
  }
}

export async function signWsTicket(
  params: {
    sub: string;
    spaceId: string;
    folderId: string;
    docId: string;
    role: Role;
    ttlSeconds?: number;
    nowSeconds?: number;
    jti?: string;
  },
  secret: string,
): Promise<{ ticket: string; payload: WsTicketPayload }> {
  const iat = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = Math.max(5, Math.min(120, params.ttlSeconds ?? DEFAULT_WS_TICKET_TTL_SECONDS));
  const payload: WsTicketPayload = {
    sub: params.sub,
    purpose: "ws-ticket",
    spaceId: params.spaceId,
    folderId: params.folderId,
    docId: params.docId,
    role: params.role,
    jti: params.jti ?? crypto.randomUUID(),
    iat,
    exp: iat + ttl,
  };
  const payloadPart = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacSha256(payloadPart, secret);
  return {
    ticket: `${payloadPart}.${base64UrlEncode(signature)}`,
    payload,
  };
}

export async function verifyWsTicket(
  ticket: string,
  secret: string,
  expected: { spaceId: string; folderId: string; docId: string },
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<WsTicketPayload | null> {
  if (!secret) return null;
  const parts = ticket.split(".");
  if (parts.length !== 2) return null;
  const [payloadPart, signaturePart] = parts;
  if (!payloadPart || !signaturePart) return null;

  const providedSignature = base64UrlDecode(signaturePart);
  if (!providedSignature) return null;
  const expectedSignature = await hmacSha256(payloadPart, secret);
  if (!timingSafeEqual(providedSignature, expectedSignature)) return null;

  const payloadBytes = base64UrlDecode(payloadPart);
  if (!payloadBytes) return null;

  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(payloadBytes));
    if (typeof parsed !== "object" || parsed === null) return null;
    const p = parsed as Partial<WsTicketPayload>;
    if (
      p.purpose !== "ws-ticket" ||
      typeof p.sub !== "string" ||
      !p.sub ||
      typeof p.jti !== "string" ||
      !p.jti ||
      typeof p.exp !== "number" ||
      !Number.isFinite(p.exp) ||
      p.exp <= nowSeconds
    ) {
      return null;
    }
    if (
      p.spaceId !== expected.spaceId ||
      p.folderId !== expected.folderId ||
      p.docId !== expected.docId
    ) {
      return null;
    }
    if (p.role !== "reader" && p.role !== "editor" && p.role !== "admin") {
      return null;
    }
    // Single-use enforcement: replay of the same ticket is rejected.
    if (!consumeTicketJti(p.jti, p.exp, nowSeconds)) {
      return null;
    }
    return p as WsTicketPayload;
  } catch {
    return null;
  }
}

export function extractBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

async function computeChallengeCodeHash(
  email: string,
  code: string,
  jti: string,
  secret: string,
): Promise<string> {
  const sig = await hmacSha256(`otp:${jti}:${email.toLowerCase()}:${code.trim()}`, secret);
  return base64UrlEncode(sig);
}

export function generateSixDigitCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const num = buf[0] % 1_000_000;
  return String(num).padStart(6, "0");
}

export async function signEmailChallenge(
  params: {
    email: string;
    code: string;
    ttlSeconds?: number;
    nowSeconds?: number;
    jti?: string;
  },
  secret: string,
): Promise<{ challengeToken: string; expiresAt: number }> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const iat = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = Math.max(
    30,
    Math.min(900, params.ttlSeconds ?? DEFAULT_EMAIL_CHALLENGE_TTL_SECONDS),
  );
  const jti = params.jti ?? crypto.randomUUID();
  const codeHash = await computeChallengeCodeHash(normalizedEmail, params.code, jti, secret);
  const payload: EmailChallengePayload = {
    purpose: "email-challenge",
    email: normalizedEmail,
    codeHash,
    jti,
    iat,
    exp: iat + ttl,
  };
  const payloadPart = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacSha256(payloadPart, secret);
  return {
    challengeToken: `${payloadPart}.${base64UrlEncode(signature)}`,
    expiresAt: payload.exp * 1000,
  };
}

export async function verifyEmailChallenge(
  params: {
    challengeToken: string;
    email: string;
    code: string;
    nowSeconds?: number;
  },
  secret: string,
): Promise<boolean> {
  if (!secret) return false;
  const nowSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const parts = params.challengeToken.split(".");
  if (parts.length !== 2) return false;
  const [payloadPart, signaturePart] = parts;
  if (!payloadPart || !signaturePart) return false;

  const providedSignature = base64UrlDecode(signaturePart);
  if (!providedSignature) return false;
  const expectedSignature = await hmacSha256(payloadPart, secret);
  if (!timingSafeEqual(providedSignature, expectedSignature)) return false;

  const payloadBytes = base64UrlDecode(payloadPart);
  if (!payloadBytes) return false;

  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(payloadBytes));
    if (typeof parsed !== "object" || parsed === null) return false;
    const p = parsed as Partial<EmailChallengePayload>;
    const normalizedEmail = params.email.trim().toLowerCase();
    if (
      p.purpose !== "email-challenge" ||
      p.email !== normalizedEmail ||
      typeof p.codeHash !== "string" ||
      typeof p.jti !== "string" ||
      !p.jti ||
      typeof p.exp !== "number" ||
      !Number.isFinite(p.exp) ||
      p.exp <= nowSeconds
    ) {
      return false;
    }

    const expectedCodeHash = await computeChallengeCodeHash(
      normalizedEmail,
      params.code,
      p.jti,
      secret,
    );
    const providedCodeBytes = encoder.encode(p.codeHash);
    const expectedCodeBytes = encoder.encode(expectedCodeHash);
    if (!timingSafeEqual(providedCodeBytes, expectedCodeBytes)) {
      return false;
    }

    // Consume single-use challenge JTI only AFTER code matches so a typo can be retried before expiry
    if (!consumeTicketJti(`otp:${p.jti}`, p.exp, nowSeconds)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

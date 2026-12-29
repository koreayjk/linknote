import { describe, expect, it } from "vitest";
import {
  attachmentDedupKey,
  isValidSha256Hex,
  sha256Hex,
} from "../src/attachments";
import { signToken, verifyToken, extractBearerToken } from "../src/auth";
import {
  canManageMembers,
  canRead,
  canWrite,
  isRole,
} from "../src/permissions";

const encode = (text: string) => new TextEncoder().encode(text);

describe("SHA-256 helpers", () => {
  it("computes standard SHA-256 digests", async () => {
    expect(await sha256Hex(encode("hello"))).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
    expect(await sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("validates hex digest format", () => {
    expect(isValidSha256Hex("a".repeat(64))).toBe(true);
    expect(isValidSha256Hex("A".repeat(64))).toBe(false);
    expect(isValidSha256Hex("a".repeat(63))).toBe(false);
    expect(isValidSha256Hex("g".repeat(64))).toBe(false);
  });
});

describe("attachment dedup keys", () => {
  const digest = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

  it("scopes deduplication to a single space", () => {
    const keyA = attachmentDedupKey("space-a", digest);
    const keyB = attachmentDedupKey("space-b", digest);
    expect(keyA).toBe(`spaces/space-a/attachments/${digest}`);
    expect(keyB).toBe(`spaces/space-b/attachments/${digest}`);
    expect(keyA).not.toBe(keyB);
  });

  it("escapes space identifiers and rejects malformed digests", () => {
    expect(attachmentDedupKey("space/with slash", digest)).toBe(
      `spaces/space%2Fwith%20slash/attachments/${digest}`,
    );
    expect(() => attachmentDedupKey("space-a", "not-a-digest")).toThrow();
    expect(() => attachmentDedupKey("", digest)).toThrow();
  });
});

describe("permission matrix", () => {
  it("classifies roles", () => {
    expect(isRole("reader")).toBe(true);
    expect(isRole("editor")).toBe(true);
    expect(isRole("admin")).toBe(true);
    expect(isRole("owner")).toBe(false);
    expect(isRole(null)).toBe(false);
  });

  it("allows readers to read but never write", () => {
    expect(canRead("reader")).toBe(true);
    expect(canWrite("reader")).toBe(false);
    expect(canManageMembers("reader")).toBe(false);
  });

  it("allows editors to read and write but not manage members", () => {
    expect(canRead("editor")).toBe(true);
    expect(canWrite("editor")).toBe(true);
    expect(canManageMembers("editor")).toBe(false);
  });

  it("allows admins to read, write, and manage members", () => {
    expect(canRead("admin")).toBe(true);
    expect(canWrite("admin")).toBe(true);
    expect(canManageMembers("admin")).toBe(true);
  });

  it("denies non-members", () => {
    expect(canRead(null)).toBe(false);
    expect(canWrite(null)).toBe(false);
    expect(canManageMembers(null)).toBe(false);
  });
});

describe("auth tokens", () => {
  const secret = "unit-test-secret";

  it("signs and verifies tokens", async () => {
    const token = await signToken(
      { sub: "user-1", exp: 2000 },
      secret,
    );
    expect(extractBearerToken(`Bearer ${token}`)).toBe(token);
    const verified = await verifyToken(token, secret, 1500);
    expect(verified?.sub).toBe("user-1");
  });

  it("rejects tampered, expired, and wrongly signed tokens", async () => {
    const token = await signToken({ sub: "user-1", exp: 2000 }, secret);
    expect(await verifyToken(token, "other-secret", 1500)).toBeNull();
    expect(await verifyToken(token, secret, 2000)).toBeNull();
    const [payload, signature] = token.split(".");
    expect(await verifyToken(`${payload}x.${signature}`, secret, 1500)).toBeNull();
    expect(await verifyToken("malformed", secret, 1500)).toBeNull();
  });

  it("parses bearer headers strictly", () => {
    expect(extractBearerToken("Bearer abc")).toBe("abc");
    expect(extractBearerToken("bearer abc")).toBe("abc");
    expect(extractBearerToken("Basic abc")).toBeNull();
    expect(extractBearerToken(null)).toBeNull();
  });
});

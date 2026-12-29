export const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function isValidSha256Hex(value: string): boolean {
  return SHA256_HEX.test(value);
}

export function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return toHex(new Uint8Array(digest));
}

export function attachmentDedupKey(spaceId: string, sha256: string): string {
  if (!spaceId) {
    throw new Error("spaceId is required");
  }
  if (!isValidSha256Hex(sha256)) {
    throw new Error("sha256 must be 64 lowercase hex characters");
  }
  return `spaces/${encodeURIComponent(spaceId)}/attachments/${sha256}`;
}

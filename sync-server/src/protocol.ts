export const TAG_SYNC_STEP1 = 0;
export const TAG_SYNC_STEP2 = 1;
export const TAG_UPDATE = 2;

export type MessageTag = typeof TAG_SYNC_STEP1 | typeof TAG_SYNC_STEP2 | typeof TAG_UPDATE;

export interface ProtocolMessage {
  tag: MessageTag;
  payload: Uint8Array;
}

export function encodeMessage(tag: MessageTag, payload: Uint8Array): Uint8Array {
  const message = new Uint8Array(payload.byteLength + 1);
  message[0] = tag;
  message.set(payload, 1);
  return message;
}

export function decodeMessage(message: ArrayBuffer | Uint8Array): ProtocolMessage | null {
  const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
  if (bytes.byteLength < 1) return null;
  const tag = bytes[0];
  if (tag !== TAG_SYNC_STEP1 && tag !== TAG_SYNC_STEP2 && tag !== TAG_UPDATE) {
    return null;
  }
  return { tag, payload: bytes.subarray(1) };
}

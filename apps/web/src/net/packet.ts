// Wire format for the codec transport (Transport B). 16-byte header + raw Opus packet.
//  0  u8   0xA0 | flags   (flags: bit0 ECHO_REQ, bit1 ECHO_REPLY, bit2 RED)
//  1  u8   channels
//  2  u16  frame samples (per channel, at 48 kHz Opus clock)
//  4  u32  sequence number (wraps)
//  8  f64  capture time, ms, in the shared (server-synchronised) clock
// 16  ...  Opus payload, or with RED: u16 length of the previous frame's payload, that payload, then
//           this frame's payload. A receiver that lost the previous packet rebuilds it from here, so one
//           lost packet costs one frame of extra delay instead of audible concealment.
// Little endian. Pure module.

export const HEADER_BYTES = 16;
export const MAGIC = 0xa0;
export const FLAG_ECHO_REQ = 1;
export const FLAG_ECHO_REPLY = 2;
export const FLAG_RED = 4;

export interface PacketHeader { flags: number; channels: number; frames: number; seq: number; captureMs: number }

export function packPacket(h: PacketHeader, payload: Uint8Array, out?: Uint8Array): Uint8Array {
  const buf = out && out.byteLength >= HEADER_BYTES + payload.byteLength ? out.subarray(0, HEADER_BYTES + payload.byteLength) : new Uint8Array(HEADER_BYTES + payload.byteLength);
  const dv = new DataView(buf.buffer, buf.byteOffset, HEADER_BYTES);
  dv.setUint8(0, MAGIC | (h.flags & 0x0f));
  dv.setUint8(1, h.channels);
  dv.setUint16(2, h.frames, true);
  dv.setUint32(4, h.seq >>> 0, true);
  dv.setFloat64(8, h.captureMs, true);
  buf.set(payload, HEADER_BYTES);
  return buf;
}

export function unpackHeader(buf: ArrayBuffer | Uint8Array): PacketHeader | null {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < HEADER_BYTES || (u8[0] & 0xf0) !== MAGIC) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, HEADER_BYTES);
  return { flags: u8[0] & 0x0f, channels: dv.getUint8(1), frames: dv.getUint16(2, true), seq: dv.getUint32(4, true), captureMs: dv.getFloat64(8, true) };
}

export function payloadOf(buf: ArrayBuffer | Uint8Array): Uint8Array {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return u8.subarray(HEADER_BYTES);
}

/** Packet whose payload also carries the previous frame (seq − 1, same frame size). */
export function packRed(h: PacketHeader, payload: Uint8Array, prev: Uint8Array): Uint8Array {
  const body = new Uint8Array(2 + prev.byteLength + payload.byteLength);
  new DataView(body.buffer).setUint16(0, prev.byteLength, true);
  body.set(prev, 2);
  body.set(payload, 2 + prev.byteLength);
  return packPacket({ ...h, flags: h.flags | FLAG_RED }, body);
}

/** This packet's own Opus payload, plus the redundant previous one when the packet carries it. */
export function splitPayload(buf: ArrayBuffer | Uint8Array, flags: number): { primary: Uint8Array; prev: Uint8Array | null } | null {
  const p = payloadOf(buf);
  if (!(flags & FLAG_RED)) return { primary: p, prev: null };
  if (p.byteLength < 2) return null;
  const n = new DataView(p.buffer, p.byteOffset, 2).getUint16(0, true);
  if (2 + n > p.byteLength) return null;
  return { primary: p.subarray(2 + n), prev: n > 0 ? p.subarray(2, 2 + n) : null };
}

/** The same packet without its redundant copy, for receivers that do not understand redundancy. */
export function stripRed(buf: ArrayBuffer): ArrayBuffer {
  const h = unpackHeader(buf);
  if (!h || !(h.flags & FLAG_RED)) return buf;
  const parts = splitPayload(buf, h.flags);
  if (!parts) return buf;
  const out = packPacket({ ...h, flags: h.flags & ~FLAG_RED }, parts.primary);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

/** Signed distance a-b on a 32-bit wrapping sequence space. */
export function seqDiff(a: number, b: number): number {
  return ((a - b) | 0);
}

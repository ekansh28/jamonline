// Wire format for the codec transport (Transport B). 16-byte header + raw Opus packet.
//  0  u8   0xA0 | flags   (flags: bit0 ECHO_REQ, bit1 ECHO_REPLY)
//  1  u8   channels
//  2  u16  frame samples (per channel, at 48 kHz Opus clock)
//  4  u32  sequence number (wraps)
//  8  f64  capture time, ms, in the shared (server-synchronised) clock
// 16  ...  Opus payload
// Little endian. Pure module.

export const HEADER_BYTES = 16;
export const MAGIC = 0xa0;
export const FLAG_ECHO_REQ = 1;
export const FLAG_ECHO_REPLY = 2;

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

/** Signed distance a-b on a 32-bit wrapping sequence space. */
export function seqDiff(a: number, b: number): number {
  return ((a - b) | 0);
}

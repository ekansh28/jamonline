// WAV (RIFF) encoding. Pure + DOM-free for tests. 24-bit PCM by default: DAW-friendly
// (REAPER, Ableton Live, Logic, FL Studio all import it directly) and lossless for 16/24-bit sources.

export function encodeWav(planes: Float32Array[], sampleRate: number, bits: 16 | 24 | 32 = 24): Uint8Array {
  const ch = planes.length;
  const frames = planes[0]?.length ?? 0;
  const float = bits === 32;
  const bps = bits / 8;
  const dataBytes = frames * ch * bps;
  const buf = new Uint8Array(44 + dataBytes);
  const v = new DataView(buf.buffer);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, float ? 3 : 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * ch * bps, true);
  v.setUint16(32, ch * bps, true); v.setUint16(34, bits, true);
  str(36, 'data'); v.setUint32(40, dataBytes, true);
  let o = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < ch; c++) {
      const x = planes[c][i];
      if (float) { v.setFloat32(o, x, true); o += 4; continue; }
      const s = x > 1 ? 1 : x < -1 ? -1 : x;
      if (bits === 16) { v.setInt16(o, Math.round(s * 32767), true); o += 2; }
      else { const n = Math.round(s * 8388607); buf[o] = n & 255; buf[o + 1] = (n >> 8) & 255; buf[o + 2] = (n >> 16) & 255; o += 3; }
    }
  }
  return buf;
}

/** Concatenate recorder chunks per channel. */
export function joinChunks(chunks: Float32Array[][], channels = 2): Float32Array[] {
  let total = 0;
  for (const c of chunks) total += c[0].length;
  const out = Array.from({ length: channels }, () => new Float32Array(total));
  let o = 0;
  for (const c of chunks) { for (let k = 0; k < channels; k++) out[k].set(c[k] ?? c[0], o); o += c[0].length; }
  return out;
}

/** Beat grid helper shared by metronome and interval mode. */
export function beatFrames(bpm: number, sampleRate: number) { return (60 / bpm) * sampleRate; }

/** Context frame at which a shared-clock time (ms) will be rendered, given a mapping sample
 *  (ctxFrame at sharedMs). Pure for testing. */
export function sharedMsToFrame(targetMs: number, refSharedMs: number, refFrame: number, sampleRate: number) {
  return Math.round(refFrame + ((targetMs - refSharedMs) / 1000) * sampleRate);
}

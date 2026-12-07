// Ogg Opus files for compressed stem export (T4.8): WebCodecs encodes, this muxes (RFC 7845).
// The muxer is pure for tests; encodeOpusFile needs a browser (OfflineAudioContext + AudioEncoder).

const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i << 24;
  for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
  CRC[i] = c >>> 0;
}
function crc32(b: Uint8Array) {
  let c = 0;
  for (let i = 0; i < b.length; i++) c = ((c << 8) ^ CRC[((c >>> 24) ^ b[i]) & 0xff]) >>> 0;
  return c >>> 0;
}

/** Opus always runs at 48 kHz inside the file; pre-skip is the encoder's look-ahead in 48 kHz samples. */
export const OPUS_PRE_SKIP = 312;

export class OggOpusWriter {
  private pages: Uint8Array[] = [];
  private seq = 0;
  private readonly serial: number;
  private pending: Uint8Array[] = [];
  /** Samples decoded so far, pre-skip included (RFC 7845 granule position). */
  private granule = 0;

  constructor(channels: number, inputRate: number, serial = 0x4a414d21) {
    this.serial = serial >>> 0;
    const head = new Uint8Array(19);
    const hv = new DataView(head.buffer);
    head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]); // OpusHead
    head[8] = 1; head[9] = channels;
    hv.setUint16(10, OPUS_PRE_SKIP, true); hv.setUint32(12, inputRate, true); hv.setInt16(16, 0, true); head[18] = 0;
    this.page([head], 0, 0x02);
    const vendor = new TextEncoder().encode('jamonline');
    const tags = new Uint8Array(8 + 4 + vendor.length + 4);
    tags.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73]); // OpusTags
    new DataView(tags.buffer).setUint32(8, vendor.length, true);
    tags.set(vendor, 12);
    this.page([tags], 0, 0);
  }

  private page(packets: Uint8Array[], granule: number, flags: number) {
    const lacing: number[] = [];
    for (const p of packets) {
      let n = p.length;
      while (n >= 255) { lacing.push(255); n -= 255; }
      lacing.push(n);
    }
    const body = packets.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(27 + lacing.length + body);
    const v = new DataView(out.buffer);
    out.set([0x4f, 0x67, 0x67, 0x53]); out[4] = 0; out[5] = flags;
    v.setUint32(6, granule % 2 ** 32, true); v.setUint32(10, Math.floor(granule / 2 ** 32), true);
    v.setUint32(14, this.serial, true); v.setUint32(18, this.seq++, true); v.setUint32(22, 0, true);
    out[26] = lacing.length; out.set(lacing, 27);
    let o = 27 + lacing.length;
    for (const p of packets) { out.set(p, o); o += p.length; }
    v.setUint32(22, crc32(out), true);
    this.pages.push(out);
  }

  /** Add one Opus packet covering `samples48k` samples. Packets are grouped about one second per page. */
  add(packet: Uint8Array, samples48k: number) {
    // Close the current page first when it is full, so the last page always carries packets (end trimming needs that).
    const segs = this.pending.reduce((a, p) => a + Math.floor(p.length / 255) + 1, 0);
    if (this.pending.length && (segs + Math.floor(packet.length / 255) + 1 > 200 || this.pending.length >= 50)) this.flush(0);
    this.pending.push(packet);
    this.granule += samples48k;
  }
  private flush(flags: number) {
    if (!this.pending.length && !flags) return;
    this.page(this.pending, this.granule, flags);
    this.pending = [];
  }

  /** Finish: `totalSamples48k` trims the padding of the last packet (end trimming). */
  finish(totalSamples48k?: number): Uint8Array {
    if (totalSamples48k != null) this.granule = Math.min(this.granule, OPUS_PRE_SKIP + totalSamples48k);
    this.flush(0x04);
    const n = this.pages.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of this.pages) { out.set(p, o); o += p.length; }
    return out;
  }
}

/** Encode float planes to an .opus (Ogg) file in the browser. Resamples to 48 kHz first if needed. */
export async function encodeOpusFile(planes: Float32Array[], sampleRate: number, kbps = planes.length > 1 ? 192 : 128): Promise<Uint8Array> {
  const ch = planes.length;
  let pcm = planes;
  if (sampleRate !== 48000) {
    const frames = Math.ceil((planes[0].length * 48000) / sampleRate);
    const off = new OfflineAudioContext(ch, Math.max(1, frames), 48000);
    const buf = new AudioBuffer({ length: Math.max(1, planes[0].length), numberOfChannels: ch, sampleRate });
    planes.forEach((p, c) => buf.copyToChannel(p as Float32Array<ArrayBuffer>, c));
    const src = new AudioBufferSourceNode(off, { buffer: buf });
    src.connect(off.destination); src.start();
    const r = await off.startRendering();
    pcm = Array.from({ length: ch }, (_, c) => r.getChannelData(c));
  }
  const total = pcm[0].length;
  // The decoder's output lags by the pre-skip, so feed that much silence at the end to get the last samples out.
  pcm = pcm.map((p) => { const q = new Float32Array(total + OPUS_PRE_SKIP); q.set(p); return q; });
  const fed = total + OPUS_PRE_SKIP;
  const ogg = new OggOpusWriter(ch, sampleRate);
  let failure: unknown = null;
  const enc = new AudioEncoder({
    output: (chunk) => {
      const b = new Uint8Array(chunk.byteLength);
      chunk.copyTo(b);
      ogg.add(b, Math.round(((chunk.duration ?? 20000) * 48000) / 1e6));
    },
    error: (e) => { failure = e; },
  });
  enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: ch, bitrate: kbps * 1000, opus: { frameDuration: 20000, application: 'audio', complexity: 10, signal: 'music' } } as AudioEncoderConfig);
  const step = 48000;
  for (let i = 0; i < fed; i += step) {
    const n = Math.min(step, fed - i);
    const data = new Float32Array(n * ch);
    for (let c = 0; c < ch; c++) data.set(pcm[c].subarray(i, i + n), c * n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: ch, timestamp: Math.round((i / 48000) * 1e6), data });
    enc.encode(ad); ad.close();
    if (enc.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 0));
  }
  await enc.flush();
  enc.close();
  if (failure) throw failure;
  return ogg.finish(total);
}

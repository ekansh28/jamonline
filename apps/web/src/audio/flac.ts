// FLAC encoder for stem export (T4.8). Pure and DOM-free so it can be tested against ffmpeg.
// Lossless and about half the size of WAV for real music; near nothing for silence.
// Uses what every decoder supports: fixed predictors (order 0-4) and LPC (orders 4, 8 and 12, 12-bit
// coefficients from Levinson-Durbin on a Welch-windowed block), Rice-coded residuals with up to
// 2^6 partitions, constant subframes for silence, and left/side stereo when it is smaller (stems
// recorded from a mono input are identical on both sides, so the side channel costs almost nothing).
// No MD5 in STREAMINFO (all zeros means "not computed", which the format allows).

const BLOCK = 4096;

class BitWriter {
  buf: Uint8Array;
  len = 0; // bytes fully written
  private acc = 0; // pending bits (< 8 after each write)
  private n = 0;
  constructor(size = 1 << 16) { this.buf = new Uint8Array(size); }
  private grow(extra: number) {
    if (this.len + extra + 8 <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.len + extra + 1024));
    b.set(this.buf.subarray(0, this.len));
    this.buf = b;
  }
  /** Write the low `bits` bits of v (bits <= 24 per call; v must be non-negative). */
  write(v: number, bits: number) {
    if (bits > 24) { this.write(Math.floor(v / 2 ** 24), bits - 24); v = v % 2 ** 24; bits = 24; }
    this.grow(4);
    this.acc = (this.acc * (1 << bits)) + (v & ((1 << bits) - 1));
    this.n += bits;
    while (this.n >= 8) {
      this.n -= 8;
      this.buf[this.len++] = (this.acc >>> this.n) & 0xff;
      this.acc &= (1 << this.n) - 1;
    }
  }
  writeSigned(v: number, bits: number) { this.write(v < 0 ? v + 2 ** bits : v, bits); }
  /** Unary: q zeros then a one. */
  unary(q: number) {
    while (q >= 24) { this.write(0, 24); q -= 24; }
    this.write(1, q + 1);
  }
  align() { if (this.n) this.write(0, 8 - this.n); }
  bytes() { return this.buf.subarray(0, this.len); }
}

const CRC8 = new Uint8Array(256), CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  CRC8[i] = c;
  let d = i << 8;
  for (let k = 0; k < 8; k++) d = d & 0x8000 ? ((d << 1) ^ 0x8005) & 0xffff : (d << 1) & 0xffff;
  CRC16[i] = d;
}
const crc8 = (b: Uint8Array, from: number, to: number) => { let c = 0; for (let i = from; i < to; i++) c = CRC8[c ^ b[i]]; return c; };
const crc16 = (b: Uint8Array, from: number, to: number) => { let c = 0; for (let i = from; i < to; i++) c = ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ b[i]]; return c; };

/** Residual of the fixed predictor of `order` (0..4) for samples x[0..n), written to r[order..n). */
function fixedResidual(x: Int32Array, n: number, order: number, r: Float64Array) {
  for (let i = order; i < n; i++) {
    switch (order) {
      case 0: r[i] = x[i]; break;
      case 1: r[i] = x[i] - x[i - 1]; break;
      case 2: r[i] = x[i] - 2 * x[i - 1] + x[i - 2]; break;
      case 3: r[i] = x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]; break;
      default: r[i] = x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4];
    }
  }
}
const zig = (v: number) => (v >= 0 ? 2 * v : -2 * v - 1);

/** Rice parameter for a partition with `cnt` residuals whose zigzag values sum to `sum`, and its approximate cost. */
function riceFor(sum: number, cnt: number): [number, number] {
  if (cnt <= 0) return [0, 0];
  let k = 0;
  while (k < 14 && cnt * 2 ** (k + 1) < sum) k++;
  return [k, cnt * (k + 1) + Math.floor(sum / 2 ** k)];
}
interface Plan { kind: 'constant' | 'fixed' | 'lpc'; order: number; part: number; params: number[]; bits: number; qc?: Int32Array; shift?: number }

const LPC_PRECISION = 12;
const LPC_ORDERS = [4, 8, 12];

/** LPC coefficients for orders 1..maxOrder (Levinson-Durbin on windowed autocorrelation). */
function lpcCoefs(x: Int32Array, n: number, maxOrder: number): Float64Array[] {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) { const t = (2 * i) / (n - 1) - 1; w[i] = x[i] * (1 - t * t); }
  const ac = new Float64Array(maxOrder + 1);
  for (let l = 0; l <= maxOrder; l++) { let a = 0; for (let i = l; i < n; i++) a += w[i] * w[i - l]; ac[l] = a; }
  const out: Float64Array[] = [];
  if (ac[0] === 0) return out;
  let err = ac[0];
  let a = new Float64Array(0);
  for (let m = 1; m <= maxOrder; m++) {
    let k = -ac[m];
    for (let j = 0; j < m - 1; j++) k -= a[j] * ac[m - 1 - j];
    k /= err;
    const na = new Float64Array(m);
    for (let j = 0; j < m - 1; j++) na[j] = a[j] + k * a[m - 2 - j];
    na[m - 1] = k;
    a = na;
    err *= 1 - k * k;
    out.push(a.map((v) => -v)); // predictor: x[i] ≈ sum c[j] * x[i-1-j]
    if (err <= 0) break;
  }
  return out;
}

function quantize(c: Float64Array): { qc: Int32Array; shift: number } {
  let max = 0;
  for (const v of c) max = Math.max(max, Math.abs(v));
  let shift = max > 0 ? LPC_PRECISION - 1 - (Math.floor(Math.log2(max)) + 1) : 0;
  shift = Math.max(0, Math.min(15, shift));
  const lim = 2 ** (LPC_PRECISION - 1);
  const qc = new Int32Array(c.length);
  let e = 0; // error feedback keeps the quantised filter close to the real one
  for (let j = 0; j < c.length; j++) {
    e += c[j] * 2 ** shift;
    const q = Math.max(-lim, Math.min(lim - 1, Math.round(e)));
    qc[j] = q; e -= q;
  }
  return { qc, shift };
}

function lpcResidual(x: Int32Array, n: number, qc: Int32Array, shift: number, r: Float64Array) {
  const order = qc.length, d = 2 ** shift;
  for (let i = order; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < order; j++) sum += qc[j] * x[i - 1 - j];
    r[i] = x[i] - Math.floor(sum / d);
  }
}

/** Best Rice partitioning of r[order..n) on top of `head` bits. Sums the finest partitions once, then merges. */
const SUMS = new Float64Array(64), CNTS = new Float64Array(64);
function bestPartition(r: Float64Array, n: number, order: number, head: number): { part: number; params: number[]; bits: number } {
  let maxPart = 0;
  while (maxPart < 6 && n % (1 << (maxPart + 1)) === 0 && n / (1 << (maxPart + 1)) > order) maxPart++;
  let parts = 1 << maxPart;
  const size = n / parts;
  for (let p = 0; p < parts; p++) {
    let sum = 0;
    const from = p === 0 ? order : p * size, to = (p + 1) * size;
    for (let i = from; i < to; i++) { const v = r[i]; sum += v >= 0 ? 2 * v : -2 * v - 1; }
    SUMS[p] = sum; CNTS[p] = to - from;
  }
  let best = { part: 0, params: [] as number[], bits: Infinity };
  for (let part = maxPart; part >= 0; part--) {
    parts = 1 << part;
    if (part < maxPart) for (let p = 0; p < parts; p++) { SUMS[p] = SUMS[2 * p] + SUMS[2 * p + 1]; CNTS[p] = CNTS[2 * p] + CNTS[2 * p + 1]; }
    const params: number[] = [];
    let bits = head + 6;
    for (let p = 0; p < parts; p++) { const [k, c] = riceFor(SUMS[p], CNTS[p]); params.push(k); bits += 4 + c; }
    if (bits < best.bits) best = { part, params, bits };
  }
  return best;
}

function planSubframe(x: Int32Array, n: number, bps: number, r: Float64Array): Plan {
  let constant = true;
  for (let i = 1; i < n; i++) if (x[i] !== x[0]) { constant = false; break; }
  if (constant) return { kind: 'constant', order: 0, part: 0, params: [], bits: 8 + bps };
  let best: Plan | null = null;
  for (let order = 0; order <= Math.min(4, n - 1); order++) {
    fixedResidual(x, n, order, r);
    const b = bestPartition(r, n, order, 8 + order * bps);
    if (!best || b.bits < best.bits) best = { kind: 'fixed', order, ...b };
  }
  if (n > 64) {
    const coefs = lpcCoefs(x, n, LPC_ORDERS[LPC_ORDERS.length - 1]);
    for (const order of LPC_ORDERS) {
      const c = coefs[order - 1];
      if (!c) break;
      const { qc, shift } = quantize(c);
      lpcResidual(x, n, qc, shift, r);
      const b = bestPartition(r, n, order, 8 + order * bps + 4 + 5 + order * LPC_PRECISION);
      if (b.bits < best!.bits) best = { kind: 'lpc', order, ...b, qc, shift };
    }
  }
  return best!;
}

function writeSubframe(w: BitWriter, x: Int32Array, n: number, bps: number, plan: Plan, r: Float64Array) {
  if (plan.kind === 'constant') { w.write(0, 8); w.writeSigned(x[0], bps); return; }
  if (plan.kind === 'lpc') {
    w.write(0, 1); w.write(0b100000 | (plan.order - 1), 6); w.write(0, 1);
    for (let i = 0; i < plan.order; i++) w.writeSigned(x[i], bps);
    w.write(LPC_PRECISION - 1, 4);
    w.writeSigned(plan.shift!, 5);
    for (const q of plan.qc!) w.writeSigned(q, LPC_PRECISION);
    lpcResidual(x, n, plan.qc!, plan.shift!, r);
  } else {
    w.write(0, 1); w.write(0b001000 | plan.order, 6); w.write(0, 1);
    for (let i = 0; i < plan.order; i++) w.writeSigned(x[i], bps);
    fixedResidual(x, n, plan.order, r);
  }
  w.write(0, 2); // Rice, 4-bit parameters
  w.write(plan.part, 4);
  const parts = 1 << plan.part, size = n / parts;
  for (let p = 0; p < parts; p++) {
    const k = plan.params[p];
    w.write(k, 4);
    const d = 2 ** k;
    for (let i = p === 0 ? plan.order : p * size; i < (p + 1) * size; i++) {
      const u = zig(r[i]);
      w.unary(Math.floor(u / d));
      if (k) w.write(u % d, k);
    }
  }
}

function utf8Num(w: BitWriter, v: number) {
  if (v < 0x80) { w.write(v, 8); return; }
  const bytes: number[] = [];
  let n = 1;
  while (v >= 2 ** (6 * n + (6 - n))) n++; // n continuation bytes
  for (let i = 0; i < n; i++) { bytes.unshift(0x80 | (v & 0x3f)); v = Math.floor(v / 64); }
  w.write(((0xff00 >> (n + 1)) & 0xff) | v, 8);
  for (const b of bytes) w.write(b, 8);
}

const RATE_CODES: Record<number, number> = { 88200: 1, 176400: 2, 192000: 3, 8000: 4, 16000: 5, 22050: 6, 24000: 7, 32000: 8, 44100: 9, 48000: 10, 96000: 11 };

/** Float planes (-1..1) to a FLAC file at 16 or 24 bits. */
export function encodeFlac(planes: Float32Array[], sampleRate: number, bits: 16 | 24 = 24): Uint8Array {
  const ch = planes.length;
  if (ch < 1 || ch > 8) throw new Error('FLAC: 1 to 8 channels');
  const frames = planes[0].length;
  const scale = bits === 16 ? 32767 : 8388607;
  const ints = planes.map((p) => {
    const o = new Int32Array(p.length);
    for (let i = 0; i < p.length; i++) { const s = p[i] > 1 ? 1 : p[i] < -1 ? -1 : p[i]; o[i] = Math.round(s * scale); }
    return o;
  });

  const w = new BitWriter(Math.max(1 << 16, frames * ch * 2));
  // fLaC + STREAMINFO (last metadata block)
  w.write(0x664c6143, 32);
  w.write(1, 1); w.write(0, 7); w.write(34, 24);
  w.write(BLOCK, 16); w.write(BLOCK, 16);
  w.write(0, 24); w.write(0, 24);
  w.write(sampleRate, 20); w.write(ch - 1, 3); w.write(bits - 1, 5);
  w.write(Math.floor(frames / 2 ** 32), 4); w.write(frames % 2 ** 32, 32);
  for (let i = 0; i < 16; i++) w.write(0, 8);

  const r = new Float64Array(BLOCK);
  const side = new Int32Array(BLOCK);
  const block = Array.from({ length: ch }, () => new Int32Array(BLOCK));
  for (let f = 0, start = 0; start < frames; f++, start += BLOCK) {
    const n = Math.min(BLOCK, frames - start);
    for (let c = 0; c < ch; c++) block[c].set(ints[c].subarray(start, start + n));
    // Channel layout: independent, or left/side for stereo when smaller.
    let assign = ch - 1;
    let plans = block.map((x) => planSubframe(x, n, bits, r));
    if (ch === 2) {
      for (let i = 0; i < n; i++) side[i] = block[0][i] - block[1][i];
      const sp = planSubframe(side, n, bits + 1, r);
      if (plans[0].bits + sp.bits < plans[0].bits + plans[1].bits) { assign = 8; plans = [plans[0], sp]; }
    }
    const h0 = w.len;
    w.write(0xfff8, 16);
    const bsCode = n === BLOCK ? 12 : 7;
    w.write(bsCode, 4); w.write(RATE_CODES[sampleRate] ?? 0, 4);
    w.write(assign, 4); w.write(bits === 16 ? 4 : 6, 3); w.write(0, 1);
    utf8Num(w, f);
    if (bsCode === 7) w.write(n - 1, 16);
    w.write(crc8(w.buf, h0, w.len), 8);
    for (let c = 0; c < ch; c++) {
      const isSide = assign === 8 && c === 1;
      writeSubframe(w, isSide ? side : block[c], n, isSide ? bits + 1 : bits, plans[c], r);
    }
    w.align();
    w.write(crc16(w.buf, h0, w.len), 16);
  }
  return w.bytes().slice();
}

/** Read back our own WAV files (PCM 16/24 or float 32) into float planes. */
export function decodeWav(buf: Uint8Array): { planes: Float32Array[]; sampleRate: number; bits: number } {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let o = 12, fmt = 0, ch = 0, sr = 0, bits = 0, data = -1, dataLen = 0;
  while (o + 8 <= buf.length) {
    const id = tag(o), len = v.getUint32(o + 4, true);
    if (id === 'fmt ') { fmt = v.getUint16(o + 8, true); ch = v.getUint16(o + 10, true); sr = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true); }
    if (id === 'data') { data = o + 8; dataLen = Math.min(len, buf.length - data); break; }
    o += 8 + len + (len & 1);
  }
  if (data < 0 || !ch) throw new Error('WAV has no audio');
  const bps = bits / 8, frames = Math.floor(dataLen / (bps * ch));
  const planes = Array.from({ length: ch }, () => new Float32Array(frames));
  for (let i = 0, p = data; i < frames; i++) {
    for (let c = 0; c < ch; c++, p += bps) {
      planes[c][i] = fmt === 3 ? v.getFloat32(p, true)
        : bits === 16 ? v.getInt16(p, true) / 32767
        : ((buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16)) << 8 >> 8) / 8388607;
    }
  }
  return { planes, sampleRate: sr, bits };
}

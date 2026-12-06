// Single-producer / single-consumer planar audio ring buffer.
// Works on SharedArrayBuffer (cross-thread, lock-free via Atomics) or plain ArrayBuffer
// (same-thread fallback). No allocation after construction. Pure: no DOM, testable in Node.

export const RB_WRITE = 0; // absolute frames written (wraps at 2^31, masked on use)
export const RB_READ = 1;  // absolute frames read
export const RB_SEQ = 2;   // producer bump counter, used for Atomics.notify / waitAsync
export const RB_CTRL_LEN = 4;

export interface RingBuffers {
  ctrl: Int32Array;
  data: Float32Array[]; // one per channel, length = capacity (power of two)
}

export function allocRing(channels: number, capacityFrames: number, shared: boolean): RingBuffers {
  let cap = 1;
  while (cap < capacityFrames) cap <<= 1;
  const mk = (bytes: number) => (shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));
  const ctrl = new Int32Array(mk(RB_CTRL_LEN * 4));
  const data: Float32Array[] = [];
  for (let c = 0; c < channels; c++) data.push(new Float32Array(mk(cap * 4)));
  return { ctrl, data };
}

export class Ring {
  readonly ctrl: Int32Array;
  readonly data: Float32Array[];
  readonly capacity: number;
  readonly mask: number;
  readonly channels: number;

  constructor(buf: RingBuffers) {
    this.ctrl = buf.ctrl;
    this.data = buf.data;
    this.capacity = buf.data[0].length;
    this.mask = this.capacity - 1;
    this.channels = buf.data.length;
    if ((this.capacity & this.mask) !== 0) throw new Error('ring capacity must be a power of two');
  }

  /** Frames available to read. */
  available(): number {
    return (Atomics.load(this.ctrl, RB_WRITE) - Atomics.load(this.ctrl, RB_READ)) | 0;
  }

  space(): number {
    return this.capacity - this.available();
  }

  readIndex(): number { return Atomics.load(this.ctrl, RB_READ); }

  /** Producer: write `frames` frames from planar source arrays starting at srcOffset.
   *  If a source has fewer channels than the ring, channel 0 is duplicated.
   *  Returns frames written (may be less than requested when full). */
  write(src: ArrayLike<ArrayLike<number>>, frames: number, srcOffset = 0): number {
    const n = Math.min(frames, this.space());
    const w = Atomics.load(this.ctrl, RB_WRITE);
    for (let c = 0; c < this.channels; c++) {
      const s = src[c < src.length ? c : 0];
      const d = this.data[c];
      for (let i = 0; i < n; i++) d[(w + i) & this.mask] = s[srcOffset + i];
    }
    Atomics.store(this.ctrl, RB_WRITE, (w + n) | 0);
    Atomics.add(this.ctrl, RB_SEQ, 1);
    return n;
  }

  /** Producer: write `frames` copies of a value (e.g. silence) or a decaying repeat callback. */
  writeFill(frames: number, value = 0): number {
    const n = Math.min(frames, this.space());
    const w = Atomics.load(this.ctrl, RB_WRITE);
    for (let c = 0; c < this.channels; c++) {
      const d = this.data[c];
      for (let i = 0; i < n; i++) d[(w + i) & this.mask] = value;
    }
    Atomics.store(this.ctrl, RB_WRITE, (w + n) | 0);
    return n;
  }

  /** Consumer: copy up to `frames` frames into dst (planar), advance read. */
  read(dst: Float32Array[], frames: number, dstOffset = 0): number {
    const n = Math.min(frames, this.available());
    const r = Atomics.load(this.ctrl, RB_READ);
    for (let c = 0; c < dst.length; c++) {
      const s = this.data[c < this.channels ? c : 0];
      const d = dst[c];
      for (let i = 0; i < n; i++) d[dstOffset + i] = s[(r + i) & this.mask];
    }
    Atomics.store(this.ctrl, RB_READ, (r + n) | 0);
    return n;
  }

  /** Consumer: sample at absolute frame index (no bounds check against write). */
  at(ch: number, abs: number): number {
    return this.data[ch][abs & this.mask];
  }

  /** Consumer: advance read pointer by n frames (drop). */
  skip(n: number): void {
    const k = Math.min(n, this.available());
    Atomics.store(this.ctrl, RB_READ, (Atomics.load(this.ctrl, RB_READ) + k) | 0);
  }
}

// One requestAnimationFrame loop for every meter on screen. Reads worklet meter views directly
// (SharedArrayBuffer or throttled copies) and writes to per-meter signals that the Meter component
// subscribes to without re-rendering. Stops when the tab is hidden or nothing is registered.
//
// Besides the live level (left, right and the louder of the two) each meter keeps a peak-hold line that
// sits for HOLD_MS and then falls at HOLD_FALL_DB_S, and the loudest peak since the last reset for the
// strip's readout. The worklet already gives the bar a smooth fall, so nothing here smooths the bar.
import { signal, type Signal } from '@preact/signals';
import { M_CLIPS, M_PEAK_L, M_PEAK_R } from '../audio/worklets/meter-math.ts';
import { toDb } from '../audio/engine.ts';

export { HOLD_MS, HOLD_FALL_DB_S, stepHold } from './meter-hold.ts';
import { stepHold } from './meter-hold.ts';
export const CLIP_SHOW_MS = 1500;

interface Entry {
  view: () => Float32Array | null;
  db: Signal<number>; left: Signal<number>; right: Signal<number>; hold: Signal<number>; max: Signal<number>; clip: Signal<boolean>; clipped: Signal<boolean>;
  heldAt: number; lastClips: number; clipUntil: number; last: number;
}

const entries = new Map<string, Entry>();
let raf = 0;
// 30 redraws a second by default: meters read the same to the eye and the browser does half the work.
export const METER_HZ = 30;
let minGapMs = 1000 / METER_HZ - 2, lastTick = 0;
/** Cap meter redraws (low power: 15 per second). 0 = every frame. */
export function setMeterRate(hz: number) { minGapMs = hz > 0 ? 1000 / hz - 2 : 0; }
/** Back to the default rate. */
export const resetMeterRate = () => setMeterRate(METER_HZ);

function tick(t: number) {
  raf = 0;
  if (minGapMs && t - lastTick < minGapMs) { schedule(); return; }
  lastTick = t;
  for (const e of entries.values()) {
    const v = e.view();
    const dt = e.last ? Math.min(100, t - e.last) : 16;
    e.last = t;
    if (!v) { e.db.value = e.left.value = e.right.value = -Infinity; continue; }
    const l = toDb(v[M_PEAK_L]), r = toDb(v[M_PEAK_R]);
    const pk = Math.max(l, r);
    e.left.value = l; e.right.value = r; e.db.value = pk;
    const [h, at] = stepHold(e.hold.peek(), e.heldAt, pk, t, dt);
    e.heldAt = at;
    if (h !== e.hold.peek()) e.hold.value = h;
    if (pk > e.max.peek() + 0.05) e.max.value = pk;
    const clips = v[M_CLIPS];
    if (clips > e.lastClips) { e.lastClips = clips; e.clipUntil = t + CLIP_SHOW_MS; if (!e.clipped.peek()) e.clipped.value = true; }
    const c = t < e.clipUntil;
    if (e.clip.peek() !== c) e.clip.value = c;
  }
  schedule();
}

function schedule() {
  if (!raf && entries.size && !document.hidden) raf = requestAnimationFrame(tick);
}
document.addEventListener('visibilitychange', schedule);

export type MeterWatch = ReturnType<typeof watchMeter>;

/** Register a meter source; returns signals plus reset and unregister functions. */
export function watchMeter(key: string, view: () => Float32Array | null) {
  const e: Entry = {
    view, db: signal(-Infinity), left: signal(-Infinity), right: signal(-Infinity), hold: signal(-Infinity), max: signal(-Infinity),
    clip: signal(false), clipped: signal(false), heldAt: 0, lastClips: view()?.[M_CLIPS] ?? 0, clipUntil: 0, last: 0,
  };
  entries.set(key, e);
  schedule();
  return {
    db: e.db, left: e.left, right: e.right, hold: e.hold, max: e.max, clip: e.clip,
    /** Stays on after any clip until reset(), like a console's clip LED. */
    clipped: e.clipped,
    /** Clear the clip lamp and the loudest-peak readout. */
    reset: () => { e.max.value = -Infinity; e.clipUntil = 0; e.clip.value = false; e.clipped.value = false; e.lastClips = e.view()?.[M_CLIPS] ?? e.lastClips; },
    dispose: () => { if (entries.get(key) === e) entries.delete(key); },
  };
}

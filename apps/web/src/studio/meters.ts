// One requestAnimationFrame loop for every meter on screen. Reads worklet meter views directly
// (SharedArrayBuffer or throttled copies) and writes to per-meter signals that the Meter component
// subscribes to without re-rendering. Stops when the tab is hidden or nothing is registered.
import { signal, type Signal } from '@preact/signals';
import { M_CLIPS, M_PEAK_L, M_PEAK_R } from '../audio/worklets/meter-math.ts';
import { toDb } from '../audio/engine.ts';

interface Entry { view: () => Float32Array | null; db: Signal<number>; clip: Signal<boolean>; lastClips: number; clipUntil: number }

const entries = new Map<string, Entry>();
let raf = 0;

function tick(t: number) {
  raf = 0;
  for (const e of entries.values()) {
    const v = e.view();
    if (!v) { e.db.value = -Infinity; continue; }
    const pk = Math.max(v[M_PEAK_L], v[M_PEAK_R]);
    e.db.value = toDb(pk);
    const clips = v[M_CLIPS];
    if (clips > e.lastClips) { e.lastClips = clips; e.clipUntil = t + 1500; }
    const c = t < e.clipUntil;
    if (e.clip.peek() !== c) e.clip.value = c;
  }
  schedule();
}

function schedule() {
  if (!raf && entries.size && !document.hidden) raf = requestAnimationFrame(tick);
}
document.addEventListener('visibilitychange', schedule);

/** Register a meter source; returns signals plus an unregister function. */
export function watchMeter(key: string, view: () => Float32Array | null) {
  const e: Entry = { view, db: signal(-Infinity), clip: signal(false), lastClips: view()?.[M_CLIPS] ?? 0, clipUntil: 0 };
  entries.set(key, e);
  schedule();
  return { db: e.db, clip: e.clip, dispose: () => { if (entries.get(key) === e) entries.delete(key); } };
}

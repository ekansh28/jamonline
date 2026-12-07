// Remembers your personal mix between visits: each musician's fader and pan (by name, since peer ids change
// every join) and the master level. Mute and solo are deliberately not remembered: coming back to a silent
// channel without knowing why is worse than re-muting it.
const KEY = 'jam.mix.v1';
const MAX_NAMES = 200;

export interface StripMemory { db: number; pan: number }
interface MixMemory { master: number; byName: Record<string, StripMemory & { at: number }> }

function load(): MixMemory {
  try {
    const m = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { master: typeof m.master === 'number' ? m.master : 0, byName: m.byName && typeof m.byName === 'object' ? m.byName : {} };
  } catch { return { master: 0, byName: {} }; }
}
function save(m: MixMemory) {
  const names = Object.entries(m.byName);
  if (names.length > MAX_NAMES) m.byName = Object.fromEntries(names.sort((a, b) => b[1].at - a[1].at).slice(0, MAX_NAMES));
  try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* storage full or blocked: the mix still works */ }
}
const norm = (name: string) => name.trim().toLowerCase();

export function recallStrip(name: string): StripMemory | null {
  const e = load().byName[norm(name)];
  return e && Number.isFinite(e.db) && Number.isFinite(e.pan) ? { db: e.db, pan: e.pan } : null;
}
export function rememberStrip(name: string, v: StripMemory) {
  const m = load();
  if (v.db === 0 && v.pan === 0) delete m.byName[norm(name)];
  else m.byName[norm(name)] = { ...v, at: Date.now() };
  save(m);
}
export function recallMaster(): number { return load().master; }
export function rememberMaster(db: number) { const m = load(); m.master = db; save(m); }

// Peak-hold ballistics for the mixer meters (pure, so it can be unit tested without a DOM).
export const HOLD_MS = 1500;
export const HOLD_FALL_DB_S = 20;

/** One step: returns the new hold level (dB) and when it was last raised (ms). */
export function stepHold(hold: number, heldAt: number, level: number, now: number, dtMs: number): [number, number] {
  if (level >= hold) return [level, now];
  if (now - heldAt < HOLD_MS) return [hold, heldAt];
  return [Math.max(level, hold - (HOLD_FALL_DB_S * dtMs) / 1000), heldAt];
}

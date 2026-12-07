import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import type { ReadonlySignal } from '@preact/signals';

/**
 * Console controls: Fader (vertical, dB), PanKnob (-1..1) and Meter (dBFS).
 *
 * Performance contract: these components never ask their parent to re-render.
 * Interaction writes straight to the DOM (CSS custom property + aria attributes) and reports the
 * new value through `onInput`. `value` may be a number or a signal; a signal is subscribed to directly,
 * so remote automation / scene recalls update the control without rendering anything above it.
 */

type Num = number | ReadonlySignal<number>;
const isSig = (v: Num): v is ReadonlySignal<number> => typeof v === 'object' && v !== null && 'peek' in v;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Subscribe to a number-or-signal prop and call `apply` on every change, outside the render cycle. */
function useValue(value: Num, apply: (v: number) => void, dragging: { current: boolean }) {
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const num = isSig(value) ? null : value;
  const sig = isSig(value) ? value : null;
  useLayoutEffect(() => {
    if (sig) return sig.subscribe((v) => { if (!dragging.current) applyRef.current(v); });
    applyRef.current(num as number);
  }, [num, sig]);
}

// ---------------------------------------------------------------- dB helpers

/** Linear gain -> dB (0 gain -> -Infinity). */
export const gainToDb = (g: number) => (g <= 0 ? -Infinity : 20 * Math.log10(g));
/** dB -> linear gain. Anything at or below `floor` is silence. */
export const dbToGain = (db: number, floor = -60) => (db <= floor ? 0 : Math.pow(10, db / 20));

// Console-style taper: more travel around unity, compressed at the bottom.
const KNOTS: [number, number][] = [[-60, 0], [-50, 6], [-40, 12], [-30, 22], [-20, 36], [-10, 54], [-5, 66], [0, 78], [6, 100], [12, 122]];
function raw(db: number): number {
  if (db <= KNOTS[0][0]) return 0;
  for (let i = 1; i < KNOTS.length; i++) {
    const [d1, r1] = KNOTS[i], [d0, r0] = KNOTS[i - 1];
    if (db <= d1) return r0 + ((db - d0) / (d1 - d0)) * (r1 - r0);
  }
  const [d0, r0] = KNOTS[KNOTS.length - 1];
  return r0 + (db - d0) * (22 / 6);
}
function unraw(r: number): number {
  for (let i = 1; i < KNOTS.length; i++) {
    const [d1, r1] = KNOTS[i], [d0, r0] = KNOTS[i - 1];
    if (r <= r1) return d0 + ((r - r0) / (r1 - r0)) * (d1 - d0);
  }
  const [d0, r0] = KNOTS[KNOTS.length - 1];
  return d0 + (r - r0) / (22 / 6);
}
/** Map dB to fader position 0..1 for a given range. */
export function faderPos(db: number, min = -60, max = 6): number {
  const lo = raw(min), hi = raw(max);
  return clamp((raw(clamp(db, min, max)) - lo) / (hi - lo), 0, 1);
}
/** Inverse of faderPos. */
export function faderDb(pos: number, min = -60, max = 6): number {
  const lo = raw(min), hi = raw(max);
  return clamp(unraw(lo + clamp(pos, 0, 1) * (hi - lo)), min, max);
}

export function formatDb(db: number, min = -60): string {
  if (db <= min || !Number.isFinite(db)) return '-∞';
  const r = Math.round(db * 10) / 10;
  return (r > 0 ? '+' : r === 0 ? '' : '') + r.toFixed(1);
}
const spokenDb = (db: number, min: number) =>
  db <= min ? 'minus infinity dB, silent' : (Math.round(db * 10) / 10).toFixed(1) + ' dB';

// ---------------------------------------------------------------- Fader

export interface FaderProps {
  /** Current gain in dB. Values <= min mean -infinity (silence). */
  value: Num;
  /** Called on every change while dragging / pressing keys. Keep it cheap (write to an AudioParam). */
  onInput: (db: number) => void;
  /** Called once when an interaction ends (pointer up / key up): good for persisting or sending to peers. */
  onChange?: (db: number) => void;
  /** Accessible name, e.g. "Alex volume". Required. */
  label: string;
  min?: number;            // default -60 (bottom = -inf)
  max?: number;            // default +6
  defaultValue?: number;   // double-click / Alt+click resets here; default 0 dB
  step?: number;           // arrow key step, default 0.5 dB (Shift = 0.1)
  /** Total height in px, default 180. */
  height?: number;
  /** Show the scale (tick labels). Default true. */
  scale?: boolean;
  /** Show numeric readout below. Default true. */
  readout?: boolean;
  disabled?: boolean;
  class?: string;
  /** A level meter drawn beside the track, sized to the cap's travel so its marks line up with the scale. */
  meter?: preact.ComponentChildren;
}

const SCALE_MARKS = [12, 6, 0, -5, -10, -20, -30, -40, -60];

export function Fader({
  value, onInput, onChange, label, min = -60, max = 6, defaultValue = 0, step = 0.5,
  height = 180, scale = true, readout = true, disabled, class: cls, meter,
}: FaderProps) {
  const track = useRef<HTMLDivElement>(null);
  const out = useRef<HTMLOutputElement>(null);
  const cur = useRef(isSig(value) ? value.peek() : value);
  const dragging = useRef(false);
  const cb = useRef({ onInput, onChange });
  cb.current = { onInput, onChange };

  const paint = (db: number) => {
    cur.current = db;
    const el = track.current;
    if (!el) return;
    el.style.setProperty('--pos', String(faderPos(db, min, max)));
    el.setAttribute('aria-valuenow', String(Math.round(Math.max(db, min) * 10) / 10));
    el.setAttribute('aria-valuetext', spokenDb(db, min));
    if (out.current) out.current.textContent = formatDb(db, min);
  };
  const set = (db: number) => {
    db = clamp(Math.round(db * 10) / 10, min, max);
    if (db === cur.current) return;
    paint(db);
    cb.current.onInput(db);
  };
  useValue(value, paint, dragging);

  const onKeyDown = (e: KeyboardEvent) => {
    if (disabled) return;
    const s = e.shiftKey ? 0.1 : step;
    const base = cur.current <= min ? min : cur.current;
    let next: number | null = null;
    switch (e.key) {
      case 'ArrowUp': case 'ArrowRight': next = base + s; break;
      case 'ArrowDown': case 'ArrowLeft': next = base - s; break;
      case 'PageUp': next = base + 6; break;
      case 'PageDown': next = base - 6; break;
      case 'Home': next = min; break;
      case 'End': next = max; break;
      case 'Enter': case '0': next = defaultValue; break;
    }
    if (next === null) return;
    e.preventDefault();
    set(next);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (disabled || e.button !== 0) return;
    const el = track.current!;
    if (e.altKey) { set(defaultValue); cb.current.onChange?.(cur.current); return; }
    e.preventDefault();
    el.focus();
    const rect = el.getBoundingClientRect();
    const capH = 30;
    const travel = rect.height - capH;
    const onCap = (e.target as Element).closest('.fader-cap');
    if (!onCap) set(faderDb(1 - (e.clientY - rect.top - capH / 2) / travel, min, max));
    let lastY = e.clientY;
    let pos = faderPos(cur.current, min, max);
    dragging.current = true;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dy = ev.clientY - lastY;
      lastY = ev.clientY;
      pos = clamp(pos - (dy / travel) * (ev.shiftKey ? 0.2 : 1), 0, 1);
      set(faderDb(pos, min, max));
    };
    const up = () => {
      dragging.current = false;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      cb.current.onChange?.(cur.current);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const marks = SCALE_MARKS.filter((m) => m <= max && m >= min);
  return (
    <div class={'fader' + (disabled ? ' is-disabled' : '') + (cls ? ' ' + cls : '')} style={{ '--h': height + 'px' }}>
      <div class="fader-body">
        {meter && <div class="fader-meter">{meter}</div>}
        {scale && (
          <div class="fader-scale" aria-hidden="true">
            {marks.map((m) => (
              <span key={m} class={m === 0 ? 'is-unity' : undefined} style={{ '--p': faderPos(m, min, max) }}>
                {m === min ? '∞' : m > 0 ? '+' + m : m === 0 ? '0' : String(-m)}
              </span>
            ))}
          </div>
        )}
        <div
          ref={track}
          class="fader-track"
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-orientation="vertical"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-disabled={disabled || undefined}
          onKeyDown={onKeyDown}
          onKeyUp={(e) => { if (/Arrow|Page|Home|End|Enter|^0$/.test(e.key)) cb.current.onChange?.(cur.current); }}
          onPointerDown={onPointerDown}
          onDblClick={() => { if (!disabled) { set(defaultValue); cb.current.onChange?.(cur.current); } }}
        >
          <span class="fader-slot" />
          <span class="fader-unity" style={{ '--p': faderPos(0, min, max) }} />
          <span class="fader-cap" />
        </div>
      </div>
      {readout && <output class="fader-readout" aria-hidden="true" ref={out} />}
    </div>
  );
}

// ---------------------------------------------------------------- PanKnob

export interface PanKnobProps {
  /** -1 (hard left) .. 0 (centre) .. 1 (hard right). */
  value: Num;
  onInput: (pan: number) => void;
  onChange?: (pan: number) => void;
  /** Accessible name, e.g. "Alex pan". */
  label: string;
  /** Diameter in px, default 34. */
  size?: number;
  readout?: boolean;
  disabled?: boolean;
  class?: string;
}

const KNOB_SWEEP = 135; // degrees either side of top
function arc(r: number, a0: number, a1: number) {
  const p = (a: number) => {
    const rad = ((a - 90) * Math.PI) / 180;
    return (20 + r * Math.cos(rad)).toFixed(2) + ' ' + (20 + r * Math.sin(rad)).toFixed(2);
  };
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  const sweep = a1 > a0 ? 1 : 0;
  return `M${p(a0)}A${r} ${r} 0 ${large} ${sweep} ${p(a1)}`;
}
export function formatPan(v: number) {
  const pct = Math.round(Math.abs(v) * 100);
  return pct === 0 ? 'C' : (v < 0 ? 'L' : 'R') + pct;
}
const spokenPan = (v: number) => {
  const pct = Math.round(Math.abs(v) * 100);
  return pct === 0 ? 'Centre' : (v < 0 ? 'Left ' : 'Right ') + pct + ' percent';
};

export function PanKnob({ value, onInput, onChange, label, size = 34, readout = true, disabled, class: cls }: PanKnobProps) {
  const root = useRef<HTMLDivElement>(null);
  const valArc = useRef<SVGPathElement>(null);
  const pointer = useRef<SVGGElement>(null);
  const out = useRef<HTMLSpanElement>(null);
  const cur = useRef(isSig(value) ? value.peek() : value);
  const dragging = useRef(false);
  const cb = useRef({ onInput, onChange });
  cb.current = { onInput, onChange };

  const paint = (v: number) => {
    cur.current = v;
    const a = v * KNOB_SWEEP;
    valArc.current?.setAttribute('d', Math.abs(a) < 0.5 ? '' : arc(15, Math.min(0, a), Math.max(0, a)));
    pointer.current?.setAttribute('transform', `rotate(${a.toFixed(1)} 20 20)`);
    const el = root.current;
    if (el) {
      el.setAttribute('aria-valuenow', String(Math.round(v * 100)));
      el.setAttribute('aria-valuetext', spokenPan(v));
    }
    if (out.current) out.current.textContent = formatPan(v);
  };
  const set = (v: number) => {
    v = clamp(Math.round(v * 100) / 100, -1, 1);
    if (Math.abs(v) < 0.015) v = 0; // detent at centre
    if (v === cur.current) return;
    paint(v);
    cb.current.onInput(v);
  };
  useValue(value, paint, dragging);

  const onKeyDown = (e: KeyboardEvent) => {
    if (disabled) return;
    const s = e.shiftKey ? 0.01 : 0.05;
    let next: number | null = null;
    switch (e.key) {
      case 'ArrowUp': case 'ArrowRight': next = cur.current + s; break;
      case 'ArrowDown': case 'ArrowLeft': next = cur.current - s; break;
      case 'PageUp': next = cur.current + 0.25; break;
      case 'PageDown': next = cur.current - 0.25; break;
      case 'Home': next = -1; break;
      case 'End': next = 1; break;
      case 'Enter': case '0': case 'c': case 'C': next = 0; break;
    }
    if (next === null) return;
    e.preventDefault();
    set(next);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (disabled || e.button !== 0) return;
    const el = root.current!;
    if (e.altKey) { set(0); cb.current.onChange?.(cur.current); return; }
    e.preventDefault();
    el.focus();
    el.setPointerCapture(e.pointerId);
    dragging.current = true;
    let lx = e.clientX, ly = e.clientY, v = cur.current;
    const move = (ev: PointerEvent) => {
      const d = (ev.clientX - lx) - (ev.clientY - ly);
      lx = ev.clientX; ly = ev.clientY;
      v = clamp(v + (d / 160) * (ev.shiftKey ? 0.2 : 1), -1, 1);
      set(v);
    };
    const up = () => {
      dragging.current = false;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      cb.current.onChange?.(cur.current);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  return (
    <div class={'knob' + (disabled ? ' is-disabled' : '') + (cls ? ' ' + cls : '')}>
      <div
        ref={root}
        class="knob-dial"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-disabled={disabled || undefined}
        style={{ width: size + 'px', height: size + 'px' }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => { if (/Arrow|Page|Home|End|Enter/.test(e.key)) cb.current.onChange?.(cur.current); }}
        onPointerDown={onPointerDown}
        onDblClick={() => { if (!disabled) { set(0); cb.current.onChange?.(cur.current); } }}
      >
        <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
          <path class="knob-track" d={arc(15, -KNOB_SWEEP, KNOB_SWEEP)} />
          <path class="knob-value" ref={valArc} d="" />
          <circle class="knob-cap" cx="20" cy="20" r="10.5" />
          <g ref={pointer}><path class="knob-pointer" d="M20 11.5v5" /></g>
          <path class="knob-centre" d="M20 2.5v2" />
        </svg>
      </div>
      {readout && <span class="knob-readout" aria-hidden="true" ref={out} />}
    </div>
  );
}

// ---------------------------------------------------------------- Meter

export interface MeterProps {
  /** Current level in dBFS (-Infinity allowed). Write to the signal from requestAnimationFrame. With `right`, this is the left channel. */
  db: ReadonlySignal<number>;
  /** Right channel: draws a second bar (stereo meter). */
  right?: ReadonlySignal<number>;
  /** Optional peak-hold level in dBFS. */
  peak?: ReadonlySignal<number>;
  /** Bottom of the scale, default -60 dBFS. */
  min?: number;
  /** Maps dBFS to 0..1 along the meter. Default: linear in dB from `min` to 0. Pass the fader's taper to read against its scale. */
  map?: (db: number) => number;
  orientation?: 'vertical' | 'horizontal';
  /** Length in px along the meter axis (vertical default 180, horizontal fills width). */
  length?: number;
  /** Thickness in px of each bar, default 6. */
  thickness?: number;
  /** dBFS values to label beside a vertical meter (for meters that have no fader scale next to them). */
  ticks?: number[];
  class?: string;
}

/**
 * Level meter: green below -18 dBFS, amber -18..-6, red above -6, clip mark at >= -0.1.
 * Purely visual (aria-hidden): pair it with a text status (e.g. "Clipping") where it matters.
 */
export function Meter({ db, right, peak, min = -60, map, orientation = 'vertical', length, thickness = 6, ticks, class: cls }: MeterProps) {
  const fillL = useRef<HTMLSpanElement>(null);
  const fillR = useRef<HTMLSpanElement>(null);
  const hold = useRef<HTMLSpanElement>(null);
  const root = useRef<HTMLSpanElement>(null);
  const toPos = (v: number) => (!Number.isFinite(v) || v <= min ? 0 : clamp(map ? map(v) : (v - min) / -min, 0, 1));

  useEffect(() => {
    let l = -Infinity, r = -Infinity;
    // Write only visible changes (1/400 of the scale): fewer style recalcs when the level hovers.
    const q = (v: number) => String(Math.round(toPos(v) * 400) / 400);
    const last = new Map<HTMLElement, string>();
    const put = (el: HTMLElement | null, k: string, v: string) => { if (el && last.get(el) !== v) { last.set(el, v); el.style.setProperty('--' + k, v); } };
    let clipped = false;
    const clip = () => { const c = Math.max(l, r) >= -0.1; if (c !== clipped) { clipped = c; root.current?.classList.toggle('is-clip', c); } };
    const u1 = db.subscribe((v) => { l = v; put(fillL.current, 'lvl', q(v)); clip(); });
    const u2 = right?.subscribe((v) => { r = v; put(fillR.current, 'lvl', q(v)); clip(); });
    const u3 = peak?.subscribe((v) => {
      put(hold.current, 'pk', q(v));
      const hot = v >= -6;
      if (hold.current && hold.current.classList.contains('is-hot') !== hot) hold.current.classList.toggle('is-hot', hot);
    });
    return () => { u1(); u2?.(); u3?.(); };
  }, [db, right, peak, min, map]);

  const vertical = orientation === 'vertical';
  const bar = (
    <span
      ref={root}
      class={'meter meter-' + orientation + (right ? ' is-stereo' : '') + (cls ? ' ' + cls : '')}
      aria-hidden="true"
      style={{
        '--hot': toPos(-18), '--clip': toPos(-6), '--zero': toPos(0), '--thick': thickness + 'px',
        ...(length ? { [vertical ? 'height' : 'width']: length + 'px' } : null),
      }}
    >
      <span class="meter-bar"><span class="meter-fill" ref={fillL} /></span>
      {right && <span class="meter-bar"><span class="meter-fill" ref={fillR} /></span>}
      {peak && <span class="meter-peak" ref={hold} />}
    </span>
  );
  if (!ticks || !vertical) return bar;
  return (
    <span class="meter-ticked" aria-hidden="true">
      {bar}
      <span class="meter-ticks">
        {ticks.map((t) => <span key={t} class={t === 0 ? 'is-zero' : undefined} style={{ '--p': toPos(t) }}>{t === 0 ? '0' : String(-t)}</span>)}
      </span>
    </span>
  );
}

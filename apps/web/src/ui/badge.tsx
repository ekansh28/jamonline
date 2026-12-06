import type { ComponentChildren } from 'preact';
import { Icon, type IconName } from './icons.tsx';

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';

export interface BadgeProps {
  tone?: Tone;
  icon?: IconName;
  /** Small leading status dot in the tone colour. */
  dot?: boolean;
  /** Outline-only variant for low-emphasis metadata. */
  outline?: boolean;
  title?: string;
  class?: string;
  children: ComponentChildren;
}

export function Badge({ tone = 'neutral', icon, dot, outline, title, class: cls, children }: BadgeProps) {
  return (
    <span class={'badge badge-' + tone + (outline ? ' badge-outline' : '') + (cls ? ' ' + cls : '')} title={title}>
      {dot && <span class="dot" aria-hidden="true" />}
      {icon && <Icon name={icon} size={14} />}
      {children}
    </span>
  );
}

export type LatencyGrade = 'excellent' | 'good' | 'noticeable' | 'difficult' | 'unknown';

export const LATENCY_GRADES: { grade: Exclude<LatencyGrade, 'unknown'>; label: string; max: number; advice: string }[] = [
  { grade: 'excellent', label: 'Excellent', max: 20, advice: 'Feels like playing in the same room.' },
  { grade: 'good', label: 'Good', max: 35, advice: 'Tight playing is comfortable for most styles.' },
  { grade: 'noticeable', label: 'Noticeable', max: 50, advice: 'Playable at slower tempos; fast parts will drift.' },
  { grade: 'difficult', label: 'Difficult', max: Infinity, advice: 'Too slow for tight timing. Consider Interval Jam.' },
];

/** Grade a one-way mouth-to-ear latency in ms: <=20 excellent, <=35 good, <=50 noticeable, else difficult. */
export function latencyGrade(ms: number | null | undefined): LatencyGrade {
  if (ms == null || !Number.isFinite(ms)) return 'unknown';
  return LATENCY_GRADES.find((g) => ms <= g.max)!.grade;
}
export function latencyLabel(grade: LatencyGrade) {
  return grade === 'unknown' ? 'Measuring' : LATENCY_GRADES.find((g) => g.grade === grade)!.label;
}

export interface LatencyBadgeProps {
  /** Latency in milliseconds, or null while unknown / measuring. */
  ms: number | null;
  /** Hide the grade word and show only "18 ms" (grade still in the accessible name and tooltip). */
  compact?: boolean;
  /** Prefix for the accessible name, e.g. "Latency to Alex". Default "Latency". */
  label?: string;
  class?: string;
}

/** Latency readout with grade colour + text grade + a 4-step bar glyph: never colour alone. */
export function LatencyBadge({ ms, compact, label = 'Latency', class: cls }: LatencyBadgeProps) {
  const grade = latencyGrade(ms);
  const word = latencyLabel(grade);
  const value = ms == null ? '-- ms' : Math.round(ms) + ' ms';
  const bars = { excellent: 4, good: 3, noticeable: 2, difficult: 1, unknown: 0 }[grade];
  return (
    <span
      class={'latency latency-' + grade + (cls ? ' ' + cls : '')}
      role="img"
      aria-label={`${label}: ${ms == null ? 'measuring' : Math.round(ms) + ' milliseconds, ' + word}`}
      title={`${label}: ${value} (${word})`}
    >
      <svg class="latency-bars" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <rect key={i} x={i * 3} y={9 - i * 3} width="2" height={3 + i * 3} rx="0.5" class={i < bars ? 'on' : 'off'} />
        ))}
      </svg>
      <span class="latency-ms">{value}</span>
      {!compact && <span class="latency-word">{word}</span>}
    </span>
  );
}

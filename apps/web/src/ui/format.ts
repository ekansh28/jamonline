import type { Region, SessionMode, SkillLevel } from '@jam/protocol';
import { HttpError } from '../api.ts';

/** Human labels for protocol enums. Keep wording identical across pages and the studio. */
export const MODE_INFO: Record<SessionMode, { label: string; short: string; summary: string }> = {
  live: {
    label: 'Live Jam',
    short: 'Live',
    summary: 'Everyone hears everyone in real time. Works best when players are within a few hundred kilometres of each other.',
  },
  studio: {
    label: 'Studio Session',
    short: 'Studio',
    summary: 'Real-time jam plus per-player stem recording to your own device, markers and a shared click.',
  },
  interval: {
    label: 'Interval Jam',
    short: 'Interval',
    summary: 'Delayed collaboration: you hear the others exactly one loop late, in time. Any distance works, but it is not real-time.',
  },
};

export const REGION_LABEL: Record<Region, string> = {
  'na-east': 'North America East',
  'na-west': 'North America West',
  sa: 'South America',
  'eu-west': 'Europe West',
  'eu-central': 'Europe Central',
  'ap-south': 'Asia South',
  'ap-east': 'Asia East',
  oceania: 'Oceania',
  africa: 'Africa',
};

export const SKILL_LABEL: Record<SkillLevel, string> = {
  beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced', pro: 'Professional',
};

export const LANGUAGES: [string, string][] = [
  ['en', 'English'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['fr', 'French'], ['de', 'German'],
  ['it', 'Italian'], ['nl', 'Dutch'], ['pl', 'Polish'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'],
  ['hi', 'Hindi'], ['ar', 'Arabic'], ['ru', 'Russian'], ['tr', 'Turkish'], ['sv', 'Swedish'],
];
export const languageLabel = (code: string | null) => (code ? LANGUAGES.find(([c]) => c === code)?.[1] ?? code.toUpperCase() : '');

/** 'electric-guitar' -> 'Electric guitar', 'r&b' -> 'R&B', 'dj' -> 'DJ'. */
export function label(slug: string): string {
  if (slug === 'r&b') return 'R&B';
  if (slug === 'dj') return 'DJ';
  if (slug === 'hip-hop') return 'Hip-hop';
  const s = slug.replace(/-/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
export function relativeTime(ts: number, now = Date.now()): string {
  const diff = ts - now;
  const abs = Math.abs(diff);
  const min = 60_000, hour = 60 * min, day = 24 * hour;
  if (abs < min) return 'just now';
  if (abs < hour) return rtf.format(Math.round(diff / min), 'minute');
  if (abs < day) return rtf.format(Math.round(diff / hour), 'hour');
  if (abs < 14 * day) return rtf.format(Math.round(diff / day), 'day');
  return dateFmt.format(ts);
}

export const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export const dateTimeFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

/** 125.4 -> "2:05" ; 3725 -> "1:02:05" */
export function duration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(r).padStart(2, '0');
}

export function bytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return (n / 1024 ** 3).toFixed(2) + ' GB';
}

/** One honest sentence for any thrown error. */
export function errorMessage(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.code === 'service_full' || e.code === 'daily_limit' || e.code === 'service_unavailable') return e.message;
    if (e.status >= 500 || e.status === 0) return 'The Jamonline service is not reachable right now. Try again in a moment.';
    if (e.status === 401) return 'Your session has ended. Reload the page to continue.';
    if (e.status === 429) return 'Too many attempts. Wait a minute and try again.';
    return e.message || 'Something went wrong.';
  }
  if (e instanceof TypeError) return 'Network error: check your connection and try again.';
  return e instanceof Error ? e.message : 'Something went wrong.';
}

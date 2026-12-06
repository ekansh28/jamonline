import { LIMITS } from '@jam/protocol';
import { HttpError } from './http.ts';

export function bad(message: string, code = 'invalid_input'): never {
  throw new HttpError(400, code, message);
}

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Request body must be a JSON object (an absent body counts as {}). */
export function body(v: unknown): Record<string, unknown> {
  if (v === undefined) return {};
  if (!isObj(v)) bad('Body must be a JSON object');
  return v;
}

// C0/C1 controls (except tab/newline handled below) and bidi overrides/isolates, which enable spoofing.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‪-‮⁦-⁩​﻿]/g;

export function sanitize(s: string, multiline: boolean): string {
  let out = s.normalize('NFC').replace(CONTROL, '');
  out = multiline ? out.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/\n{3,}/g, '\n\n') : out.replace(/[\r\n\t]+/g, ' ');
  return out.trim();
}

interface TextOpts { min?: number; max: number; multiline?: boolean }

export function text(v: unknown, field: string, o: TextOpts): string {
  if (typeof v !== 'string') bad(`${field} must be a string`);
  if (v.length > o.max * 4) bad(`${field} is too long`);
  const s = sanitize(v, !!o.multiline);
  if (s.length < (o.min ?? 0)) bad(`${field} must be at least ${o.min} characters`);
  if (s.length > o.max) bad(`${field} must be at most ${o.max} characters`);
  return s;
}

export function optText(v: unknown, field: string, o: TextOpts): string | undefined {
  return v === undefined ? undefined : text(v, field, o);
}

export function oneOf<T extends string>(v: unknown, list: readonly T[], field: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) bad(`${field} must be one of: ${list.join(', ')}`);
  return v as T;
}

/** undefined -> undefined, null -> null, otherwise must be in list. */
export function optNullableOneOf<T extends string>(v: unknown, list: readonly T[], field: string): T | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  return oneOf(v, list, field);
}

export function enumArray<T extends string>(v: unknown, list: readonly T[], field: string, max: number): T[] {
  if (!Array.isArray(v)) bad(`${field} must be an array`);
  if (v.length > max) bad(`${field} has too many entries`);
  const out: T[] = [];
  for (const x of v) {
    const e = oneOf(x, list, field);
    if (!out.includes(e)) out.push(e);
  }
  return out;
}

export function bool(v: unknown, field: string): boolean {
  if (typeof v !== 'boolean') bad(`${field} must be a boolean`);
  return v;
}

export function int(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) bad(`${field} must be an integer in ${min}..${max}`);
  return v;
}

export function num(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) bad(`${field} must be a number in ${min}..${max}`);
  return v;
}

export function handle(v: unknown): string {
  if (typeof v !== 'string') bad('handle must be a string', 'invalid_handle');
  const h = v.trim().toLowerCase();
  if (h.length < LIMITS.handle.min || h.length > LIMITS.handle.max || !LIMITS.handle.re.test(h)) {
    bad(`handle must be ${LIMITS.handle.min}-${LIMITS.handle.max} characters: a-z, 0-9, _`, 'invalid_handle');
  }
  return h;
}

export function password(v: unknown): string {
  if (typeof v !== 'string') bad('password must be a string', 'invalid_password');
  if (v.length < LIMITS.password.min || v.length > LIMITS.password.max) {
    bad(`password must be ${LIMITS.password.min}-${LIMITS.password.max} characters`, 'invalid_password');
  }
  return v;
}

export const LANGUAGE_RE = /^[a-z]{2,3}$/;

export function language(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string') bad('language must be a string');
  const l = v.trim().toLowerCase().split('-')[0];
  if (!LANGUAGE_RE.test(l)) bad('language must be a BCP-47 primary tag like "en"');
  return l;
}

export const TS_DENOMS = [2, 4, 8, 16];

export function timeSig(v: unknown): [number, number] {
  if (!Array.isArray(v) || v.length !== 2) bad('timeSig must be [numerator, denominator]');
  const n = int(v[0], 'timeSig numerator', 1, 16);
  const d = v[1];
  if (typeof d !== 'number' || !TS_DENOMS.includes(d)) bad('timeSig denominator must be 2, 4, 8 or 16');
  return [n, d];
}

export function bpm(v: unknown): number {
  const b = num(v, 'bpm', LIMITS.bpm.min, LIMITS.bpm.max);
  return Math.round(b * 10) / 10;
}

export const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

export function id(v: unknown, field: string): string {
  if (typeof v !== 'string' || !ID_RE.test(v)) bad(`${field} is not a valid id`);
  return v;
}

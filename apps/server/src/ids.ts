import { randomBytes } from 'node:crypto';

/** URL-safe random id; 9 bytes -> 12 chars, 12 bytes -> 16 chars. */
export function newId(bytes = 12): string {
  return randomBytes(bytes).toString('base64url');
}

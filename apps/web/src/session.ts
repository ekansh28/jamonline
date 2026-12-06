import { signal } from '@preact/signals';
import type { SelfUser } from '@jam/protocol';
import { api } from './api.ts';

export const me = signal<SelfUser | null>(null);
export const meLoaded = signal(false);

export async function loadMe() {
  try { me.value = (await api.me()).user; } catch { me.value = null; }
  meLoaded.value = true;
}

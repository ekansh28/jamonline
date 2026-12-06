import { api } from './api.ts';
import { me } from './session.ts';

export const NAME_KEY = 'jam.guestName';

/** No sign-up: create this browser's profile from just a name (remembered for next time). */
export async function startWithName(name: string) {
  const n = name.trim();
  if (n) localStorage.setItem(NAME_KEY, n);
  me.value = (await api.guest(n || 'Guest musician')).user;
  return me.value;
}

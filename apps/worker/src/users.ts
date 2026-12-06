import { GENRES, INSTRUMENTS, type PublicUser, type SelfUser } from '@jam/protocol';
import type { UserRow } from './rows.ts';

// ---------- user shape ----------

function parseArr<T extends string>(json: string, list: readonly T[]): T[] {
  try {
    const a = JSON.parse(json);
    return Array.isArray(a) ? a.filter((x): x is T => (list as readonly string[]).includes(x)) : [];
  } catch { return []; }
}

export function toPublicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    handle: u.handle,
    displayName: u.display_name,
    instruments: parseArr(u.instruments, INSTRUMENTS),
    genres: parseArr(u.genres, GENRES),
    skill: (u.skill as PublicUser['skill']) ?? null,
    region: u.show_region ? ((u.region as PublicUser['region']) ?? null) : null,
    bio: u.bio,
    influences: u.influences,
    lookingForBand: !!u.looking_for_band,
    equipment: u.equipment,
    availability: u.availability,
    createdAt: u.created_at,
  };
}

export function toSelfUser(u: UserRow): SelfUser {
  return {
    ...toPublicUser(u),
    region: (u.region as SelfUser['region']) ?? null, // owner always sees their own region
    privacy: { showRegion: !!u.show_region, discoverable: !!u.discoverable },
    guest: !!u.is_guest,
  };
}

import type {
  ApiError, CreateRoomRequest, CreateRoomResponse, IceConfigResponse, JoinRoomRequest,
  JoinRoomResponse, PublicUser, RoomSummary, SelfUser,
} from '@jam/protocol';

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    // X-JO header: CSRF guard (server rejects mutating requests without it; cross-site forms cannot set it)
    headers: body !== undefined ? { 'content-type': 'application/json', 'x-jo': '1' } : { 'x-jo': '1' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data as Partial<ApiError>;
    // No JSON body: Cloudflare answered instead of the app (e.g. the plan's daily request limit, error 1027).
    if (!e.code && (res.status === 429 || res.status >= 500)) {
      throw new HttpError(res.status, 'service_unavailable', 'Jamonline has reached its usage limit or is overloaded right now. Try again later.');
    }
    throw new HttpError(res.status, e.code ?? 'http_' + res.status, e.error ?? res.statusText);
  }
  return data as T;
}

export interface RoomFilters {
  q?: string; mode?: string; genre?: string; skill?: string; language?: string; region?: string; instrument?: string;
}
export interface RadarMatch {
  user: PublicUser; score: number; reasons: string[]; regionDistance: number;
  /** Estimated one-way delay between you (ms), from measurements; null when only the region is known. */
  estMs: number | null; estSource: 'played' | 'edge' | 'region' | 'unknown';
}
export interface Band { id: string; name: string; description: string; members: { user: PublicUser; role: 'owner' | 'member' }[]; createdAt: number }
export interface Rehearsal { id: string; bandId: string; title: string; startsAt: number; durationMin: number; roomId: string | null }
export interface SessionHistoryItem { roomId: string; roomName: string; joinedAt: number; leftAt: number | null }
export interface FriendEntry { user: PublicUser; status: 'friends' | 'incoming' | 'outgoing' }

export const api = {
  me: () => req<{ user: SelfUser | null }>('GET', '/api/me'),
  register: (b: { handle: string; displayName: string; password: string }) => req<{ user: SelfUser }>('POST', '/api/auth/register', b),
  guest: (displayName: string) => req<{ user: SelfUser }>('POST', '/api/auth/guest', { displayName }),
  login: (b: { handle: string; password: string }) => req<{ user: SelfUser }>('POST', '/api/auth/login', b),
  logout: () => req<void>('POST', '/api/auth/logout', {}),
  deleteAccount: (password?: string) => req<void>('POST', '/api/me/delete', password ? { password } : {}),
  claim: (b: { handle: string; password: string }) => req<{ user: SelfUser }>('POST', '/api/auth/claim', b),
  updateProfile: (b: Partial<Omit<SelfUser, 'id' | 'handle' | 'createdAt'>>) => req<{ user: SelfUser }>('PATCH', '/api/me', b),
  user: (handle: string) => req<{ user: PublicUser }>('GET', '/api/users/' + encodeURIComponent(handle)),

  rooms: (f: RoomFilters = {}) => req<{ rooms: RoomSummary[] }>('GET', '/api/rooms?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][])),
  room: (id: string) => req<{ room: RoomSummary }>('GET', '/api/rooms/' + encodeURIComponent(id)),
  createRoom: (b: CreateRoomRequest) => req<CreateRoomResponse>('POST', '/api/rooms', b),
  joinRoom: (id: string, b: JoinRoomRequest) => req<JoinRoomResponse>('POST', `/api/rooms/${encodeURIComponent(id)}/join`, b),
  resolveInvite: (code: string) => req<{ room: RoomSummary }>('GET', '/api/invites/' + encodeURIComponent(code)),
  /** ICE servers (STUN + short-lived TURN credentials). Kept for half their lifetime so rejoining skips a request. */
  ice: async (): Promise<IceConfigResponse> => {
    const KEY = 'jam.ice.v1';
    try {
      const hit = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { until: number; res: IceConfigResponse } | null;
      if (hit && hit.until > Date.now()) return hit.res;
    } catch { /* ignore */ }
    const res = await req<IceConfigResponse>('GET', '/api/ice');
    try { sessionStorage.setItem(KEY, JSON.stringify({ until: Date.now() + (res.ttl * 1000) / 2, res })); } catch { /* storage full or blocked */ }
    return res;
  },

  radar: () => req<{ matches: RadarMatch[] }>('GET', '/api/radar'),
  reportEdge: (rttMs: number) => req<{ ok: true; colo: string | null }>('POST', '/api/me/edge', { rttMs }),
  friends: () => req<{ friends: FriendEntry[] }>('GET', '/api/friends'),
  addFriend: (handle: string) => req<void>('POST', '/api/friends', { handle }),
  removeFriend: (userId: string) => req<void>('DELETE', '/api/friends/' + userId),
  block: (userId: string) => req<void>('POST', '/api/blocks', { userId }),
  report: (b: { userId: string; roomId?: string; reason: string }) => req<void>('POST', '/api/reports', b),

  bands: () => req<{ bands: Band[] }>('GET', '/api/bands'),
  createBand: (b: { name: string; description: string }) => req<{ band: Band }>('POST', '/api/bands', b),
  inviteToBand: (bandId: string, handle: string) => req<void>('POST', `/api/bands/${bandId}/members`, { handle }),
  rehearsals: () => req<{ rehearsals: Rehearsal[] }>('GET', '/api/rehearsals'),
  scheduleRehearsal: (b: { bandId: string; title: string; startsAt: number; durationMin: number }) => req<{ rehearsal: Rehearsal }>('POST', '/api/rehearsals', b),
  history: () => req<{ sessions: SessionHistoryItem[] }>('GET', '/api/history'),
};

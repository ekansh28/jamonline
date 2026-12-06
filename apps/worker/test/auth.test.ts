import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client, joinWs, newUser, roomBody, start, type TestServer } from './helpers.ts';

let s: TestServer;
before(async () => { s = await start(); });
after(async () => { await s.close(); });

describe('auth', () => {
  test('register, me, logout, login', async () => {
    const c = new Client(s.base);
    assert.deepEqual((await c.get('/api/me')).body, { user: null });

    const r = await c.post('/api/auth/register', { handle: 'Carol_1', displayName: 'Carol', password: 'a-strong-password' });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.handle, 'carol_1');
    assert.equal(r.body.user.pw_hash, undefined);
    const setCookie = r.headers.getSetCookie()[0];
    assert.match(setCookie, /^jo_sid=[A-Za-z0-9_-]{43};/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Path=\//);
    assert.match(setCookie, /Max-Age=2592000/);
    assert.doesNotMatch(setCookie, /Secure/);

    const me = await c.get('/api/me');
    assert.equal(me.body.user.handle, 'carol_1');
    assert.deepEqual(me.body.user.privacy, { showRegion: true, discoverable: true });

    // the raw token is never stored
    const token = c.cookie.split('=')[1];
    const rows = await s.sql<{ token_hash: string }>('SELECT token_hash FROM sessions');
    assert.ok(rows.every((x) => x.token_hash !== token && x.token_hash.length === 64));

    const dup = await new Client(s.base).post('/api/auth/register', { handle: 'carol_1', displayName: 'X', password: 'a-strong-password' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'handle_taken');

    const oldCookie = c.cookie;
    assert.equal((await c.post('/api/auth/logout')).status, 204);
    assert.deepEqual((await c.get('/api/me')).body, { user: null });
    // the old session token no longer works
    const replay = new Client(s.base); replay.cookie = oldCookie;
    assert.deepEqual((await replay.get('/api/me')).body, { user: null });

    const bad = await c.post('/api/auth/login', { handle: 'carol_1', password: 'wrong-password!!' });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.code, 'invalid_credentials');
    const unknown = await c.post('/api/auth/login', { handle: 'nobody_here', password: 'wrong-password!!' });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.code, 'invalid_credentials');

    const ok = await c.post('/api/auth/login', { handle: 'CAROL_1', password: 'a-strong-password' });
    assert.equal(ok.status, 200);
    assert.equal((await c.get('/api/me')).body.user.handle, 'carol_1');
  });

  test('CSRF: mutating requests need x-jo and a same-origin Origin', async () => {
    const c = await newUser(s.base);
    const noHeader = await fetch(s.base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json', cookie: c.cookie }, body: JSON.stringify(roomBody()) });
    assert.equal(noHeader.status, 403);
    assert.equal(((await noHeader.json()) as { code: string }).code, 'csrf');

    const evil = await c.req('POST', '/api/rooms', roomBody(), { origin: 'https://evil.example' });
    assert.equal(evil.status, 403);
    assert.equal(evil.body.code, 'bad_origin');

    const nullOrigin = await c.req('POST', '/api/rooms', roomBody(), { origin: 'null' });
    assert.equal(nullOrigin.status, 403);

    const same = await c.req('POST', '/api/rooms', roomBody(), { origin: s.base });
    assert.equal(same.status, 201);

    // logout is protected too
    const lo = await fetch(s.base + '/api/auth/logout', { method: 'POST', headers: { cookie: c.cookie } });
    assert.equal(lo.status, 403);
  });

  test('validation errors', async () => {
    const c = new Client(s.base);
    const cases: [unknown, string][] = [
      [{ handle: 'ab', displayName: 'x', password: 'longpassword-1' }, 'invalid_handle'],
      [{ handle: 'bad handle!', displayName: 'x', password: 'longpassword-1' }, 'invalid_handle'],
      [{ handle: 'okhandle', displayName: 'x', password: 'short' }, 'invalid_password'],
      [{ handle: 'okhandle', displayName: 'x'.repeat(41), password: 'longpassword-1' }, 'invalid_input'],
      [{ handle: 'okhandle', displayName: 'x', password: 'okhandle-12345' }, 'weak_password'],
      [[1, 2], 'invalid_input'],
    ];
    for (const [body, code] of cases) {
      const r = await c.post('/api/auth/register', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.code, code);
      assert.equal(typeof r.body.error, 'string');
    }
    const badJson = await c.req('POST', '/api/auth/login', '{nope');
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.code, 'bad_json');

    const big = await c.req('POST', '/api/auth/login', JSON.stringify({ handle: 'x', password: 'y'.repeat(20_000) }));
    assert.equal(big.status, 413);

    const wrongType = await c.req('POST', '/api/auth/login', 'handle=x', { 'content-type': 'text/plain' });
    assert.equal(wrongType.status, 415);

    const u = await newUser(s.base);
    for (const body of [{ instruments: ['kazoo'] }, { region: 'mars' }, { skill: 'godlike' }, { genres: 'rock' }, { privacy: { discoverable: 'yes' } }, { bio: 'x'.repeat(501) }]) {
      const r = await u.req('PATCH', '/api/me', body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    const okPatch = await u.req('PATCH', '/api/me', { instruments: ['bass', 'bass', 'drums'], region: 'eu-west', bio: 'hi‮there', privacy: { showRegion: false } });
    assert.equal(okPatch.status, 200);
    assert.deepEqual(okPatch.body.user.instruments, ['bass', 'drums']);
    assert.equal(okPatch.body.user.bio, 'hithere');
    assert.equal(okPatch.body.user.region, 'eu-west'); // owner still sees it

    assert.equal((await c.get('/api/nope')).status, 404);
    assert.equal((await c.req('PUT', '/api/me', {})).status, 405);
    assert.equal((await c.get('/api/ice')).status, 401);
  });

  test('public profile respects privacy', async () => {
    const u = await newUser(s.base, { region: 'eu-west', privacy: { showRegion: false } });
    const anon = new Client(s.base);
    const p = await anon.get('/api/users/' + u.user.handle);
    assert.equal(p.status, 200);
    assert.equal(p.body.user.region, null);
    assert.equal(p.body.user.privacy, undefined);
    assert.ok(!JSON.stringify(p.body).includes('127.0.0.1'));

    await u.req('PATCH', '/api/me', { privacy: { discoverable: false } });
    assert.equal((await anon.get('/api/users/' + u.user.handle)).status, 404);
    assert.equal((await u.get('/api/users/' + u.user.handle)).status, 200); // self can still see
  });

  test('security headers', async () => {
    const r = await fetch(s.base + '/api/me');
    assert.match(r.headers.get('content-security-policy')!, /default-src 'self'.*connect-src 'self' ws: wss:.*frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(r.headers.get('cross-origin-embedder-policy'), 'require-corp');
    assert.match(r.headers.get('permissions-policy')!, /microphone=\(self\).*midi=\(self\)/);
  });

  test('account deletion removes user data and live sockets', async () => {
    const a = await newUser(s.base);
    const b = await newUser(s.base);
    await a.post('/api/friends', { handle: b.user.handle });
    await b.post('/api/friends', { handle: a.user.handle });
    const band = await a.post('/api/bands', { name: 'Doomed', description: '' });
    const room = (await b.post('/api/rooms', roomBody())).body.room;
    const { w } = await joinWs(s, a, room.id);

    const wrong = await a.post('/api/me/delete', { password: 'not-my-password' });
    assert.equal(wrong.status, 403);

    const del = await a.post('/api/me/delete', { password: 'longpassword-123' });
    assert.equal(del.status, 204);
    assert.equal((await w.waitClose()).code, 4002);
    assert.deepEqual((await a.get('/api/me')).body, { user: null });
    const id = a.user.id;
    for (const [t, col] of [['users', 'id'], ['sessions', 'user_id'], ['friend_requests', 'from_id'], ['friend_requests', 'to_id'], ['band_members', 'user_id'], ['history', 'user_id']]) {
      assert.equal((await s.sql<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = '${id}'`))[0].n, 0, `${t}.${col}`);
    }
    assert.equal((await s.sql<{ n: number }>(`SELECT COUNT(*) AS n FROM bands WHERE id = '${band.body.band.id}'`))[0].n, 0);
    assert.equal((await b.get('/api/friends')).body.friends.length, 0);
    const login = await new Client(s.base).post('/api/auth/login', { handle: a.user.handle, password: 'longpassword-123' });
    assert.equal(login.status, 401);
  });
});

describe('auth rate limit', () => {
  test('login attempts are limited per IP', async () => {
    const s2 = await start({ rates: { auth: { capacity: 3, windowMs: 60_000 } } });
    try {
      const c = new Client(s2.base);
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) codes.push((await c.post('/api/auth/login', { handle: 'whoever', password: 'whatever-pass' })).status);
      assert.deepEqual(codes, [401, 401, 401, 429, 429]);
    } finally { await s2.close(); }
  });

  test('X-Forwarded-For is ignored unless TRUST_PROXY', async () => {
    const s2 = await start({ rates: { auth: { capacity: 1, windowMs: 60_000 } } });
    try {
      const c = new Client(s2.base);
      assert.equal((await c.req('POST', '/api/auth/login', { handle: 'x1x', password: 'y' }, { 'x-forwarded-for': '1.1.1.1' })).status, 401);
      assert.equal((await c.req('POST', '/api/auth/login', { handle: 'x1x', password: 'y' }, { 'x-forwarded-for': '2.2.2.2' })).status, 429);
    } finally { await s2.close(); }
    const s3 = await start({ trustProxy: true, rates: { auth: { capacity: 1, windowMs: 60_000 } } });
    try {
      const c = new Client(s3.base);
      assert.equal((await c.req('POST', '/api/auth/login', { handle: 'x1x', password: 'y' }, { 'x-forwarded-for': '1.1.1.1' })).status, 401);
      assert.equal((await c.req('POST', '/api/auth/login', { handle: 'x1x', password: 'y' }, { 'x-forwarded-for': '2.2.2.2' })).status, 401);
    } finally { await s3.close(); }
  });
});

test('no-login profile: a name is enough to join, create rooms and use social; can be kept as an account', async () => {
  const srv = s;
  const host = new Client(srv.base);
  await host.post('/api/auth/register', { handle: 'hostg', displayName: 'Host', password: 'correct horse battery' });
  const cr = await host.post('/api/rooms', { name: 'Guest room', mode: 'live', visibility: 'private', capacity: 4 });
  const guest = new Client(srv.base);
  const g = await guest.post('/api/auth/guest', { displayName: 'Sam' });
  assert.equal(g.status, 201);
  assert.equal(g.body.user.guest, true);
  assert.equal(g.body.user.displayName, 'Sam');
  assert.ok(g.body.user.handle.startsWith('guest_'));
  assert.match(g.headers.get('set-cookie') ?? '', /Max-Age=31536000/);
  const j = await guest.post(`/api/rooms/${cr.body.room.id}/join`, { invite: cr.body.inviteCode });
  assert.equal(j.status, 200);
  assert.ok(j.body.ticket);
  // full rights without an account
  const c = await guest.post('/api/rooms', { name: 'Mine', mode: 'live', visibility: 'public', capacity: 4 });
  assert.equal(c.status, 201);
  assert.equal((await guest.post('/api/friends', { handle: 'hostg' })).status < 300, true);
  assert.equal((await guest.req('PATCH', '/api/me', { bio: 'drums' })).body.user.bio, 'drums');
  // no password login for a profile without one
  const l = await new Client(srv.base).post('/api/auth/login', { handle: g.body.user.handle, password: '!guest' });
  assert.equal(l.status, 401);
  // keep it as an account
  assert.equal((await guest.post('/api/auth/claim', { handle: 'hostg', password: 'another long phrase' })).status, 409);
  const k = await guest.post('/api/auth/claim', { handle: 'sam_drums', password: 'another long phrase' });
  assert.equal(k.status, 200, JSON.stringify(k.body));
  assert.equal(k.body.user.guest, false);
  assert.equal(k.body.user.handle, 'sam_drums');
  assert.equal((await guest.get('/api/me')).body.user.id, g.body.user.id);
  assert.equal((await guest.post('/api/auth/claim', { handle: 'sam2', password: 'another long phrase' })).status, 409);
  const l2 = await new Client(srv.base).post('/api/auth/login', { handle: 'sam_drums', password: 'another long phrase' });
  assert.equal(l2.status, 200);
  assert.equal((await new Client(srv.base).get('/api/rooms/' + c.body.room.id)).body.room.name, 'Mine');
});

test('a no-login profile can delete itself without a password', async () => {
  const guest = new Client(s.base);
  await guest.post('/api/auth/guest', { displayName: 'Temp' });
  assert.equal((await guest.post('/api/me/delete', {})).status < 300, true);
  assert.deepEqual((await guest.get('/api/me')).body, { user: null });
});

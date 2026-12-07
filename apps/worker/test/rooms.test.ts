import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client, WsClient, joinWs, newUser, roomBody, sleep, start, type TestServer } from './helpers.ts';

let s: TestServer;
before(async () => { s = await start(); });
after(async () => { await s.close(); });

describe('rooms', () => {
  test('create validates input', async () => {
    const c = await newUser(s.base);
    const bad = [
      { name: 'ab' }, { mode: 'karaoke' }, { visibility: 'secret' }, { capacity: 1 }, { capacity: 61 }, { capacity: 4.5 },
      { genre: 'polka' }, { region: 'moon' }, { bpm: 10 }, { timeSig: [4, 3] }, { timeSig: [17, 4] }, { language: 'english!' },
      { password: 'abc' }, { intervalBars: 0 }, { description: 'x'.repeat(281) },
    ];
    for (const o of bad) {
      const r = await c.post('/api/rooms', roomBody(o));
      assert.equal(r.status, 400, JSON.stringify(o));
      assert.ok(r.body.code && r.body.error);
    }
    const anon = new Client(s.base);
    assert.equal((await anon.post('/api/rooms', roomBody())).status, 401);
  });

  test('create, list, filters, private rooms hidden', async () => {
    const host = await newUser(s.base);
    const r1 = await host.post('/api/rooms', roomBody({ name: 'Funky Tuesday', genre: 'funk', skill: 'advanced', language: 'en-US', region: 'eu-west', mode: 'studio', timeSig: [7, 8], bpm: 96.55 }));
    assert.equal(r1.status, 201);
    assert.match(r1.body.inviteCode, /^[A-Za-z0-9_-]{10,}$/);
    const room = r1.body.room;
    assert.equal(room.language, 'en');
    assert.deepEqual(room.timeSig, [7, 8]);
    assert.equal(room.bpm, 96.6);
    assert.equal(room.hostName, host.user.displayName);
    assert.equal(room.occupancy, 0);
    assert.equal(room.hasPassword, false);

    await host.post('/api/rooms', roomBody({ name: 'Metal Night', genre: 'metal', region: 'na-east' }));
    const priv = await host.post('/api/rooms', roomBody({ name: 'Secret Funky', visibility: 'private', genre: 'funk' }));
    assert.equal(priv.status, 201);

    const anon = new Client(s.base);
    const all = (await anon.get('/api/rooms')).body.rooms;
    assert.ok(all.some((r: any) => r.id === room.id));
    assert.ok(!all.some((r: any) => r.id === priv.body.room.id), 'private room must not be listed');

    const q = (await anon.get('/api/rooms?q=funky')).body.rooms;
    assert.deepEqual(q.map((r: any) => r.id), [room.id]);
    assert.deepEqual((await anon.get('/api/rooms?genre=funk&skill=advanced&language=en&region=eu-west&mode=studio')).body.rooms.map((r: any) => r.id), [room.id]);
    assert.equal((await anon.get('/api/rooms?genre=funk&mode=live')).body.rooms.filter((r: any) => r.id === room.id).length, 0);
    assert.equal((await anon.get('/api/rooms?q=%25')).body.rooms.length, 0, 'LIKE wildcards are escaped');
    assert.equal((await anon.get('/api/rooms?genre=polka')).status, 400);

    // private room is reachable by id and via invite
    assert.equal((await anon.get('/api/rooms/' + priv.body.room.id)).status, 200);
    const inv = await anon.get('/api/invites/' + priv.body.inviteCode);
    assert.equal(inv.status, 200);
    assert.equal(inv.body.room.id, priv.body.room.id);
    assert.equal((await anon.get('/api/invites/notarealcode123')).status, 404);
    assert.equal((await anon.get('/api/rooms/doesnotexist')).status, 404);
  });

  test('instrument filter matches current musicians', async () => {
    const host = await newUser(s.base, { instruments: ['cello'] });
    const room = (await host.post('/api/rooms', roomBody({ name: 'Cello Corner' }))).body.room;
    const anon = new Client(s.base);
    const before = (await anon.get('/api/rooms?instrument=cello')).body.rooms;
    assert.ok(!before.some((r: any) => r.id === room.id));
    const { w } = await joinWs(s, host, room.id);
    const during = (await anon.get('/api/rooms?instrument=cello')).body.rooms;
    assert.ok(during.some((r: any) => r.id === room.id && r.occupancy === 1));
    assert.ok(!(await anon.get('/api/rooms?instrument=dj')).body.rooms.some((r: any) => r.id === room.id));
    w.close();
  });

  test('password, invite and private-room access', async () => {
    const host = await newUser(s.base);
    const guest = await newUser(s.base);
    const pw = await host.post('/api/rooms', roomBody({ password: 'letmein' }));
    assert.equal(pw.body.room.hasPassword, true);
    const id = pw.body.room.id;
    assert.equal((await guest.post(`/api/rooms/${id}/join`, {})).body.code, 'password_required');
    assert.equal((await guest.post(`/api/rooms/${id}/join`, { password: 'nope' })).body.code, 'bad_password');
    const ok = await guest.post(`/api/rooms/${id}/join`, { password: 'letmein' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.wsUrl, '/ws');
    assert.equal(typeof ok.body.ticket, 'string');
    // invite skips the password; creator does not need it
    assert.equal((await guest.post(`/api/rooms/${id}/join`, { invite: pw.body.inviteCode })).status, 200);
    assert.equal((await host.post(`/api/rooms/${id}/join`, {})).status, 200);
    // stored password is hashed
    const [row] = await s.sql<{ pw_hash: string }>(`SELECT pw_hash FROM rooms WHERE id = '${id}'`);
    assert.match(row.pw_hash, /^p1\$\d+\$/);

    const priv = await host.post('/api/rooms', roomBody({ visibility: 'private' }));
    assert.equal((await guest.post(`/api/rooms/${priv.body.room.id}/join`, {})).body.code, 'invite_required');
    assert.equal((await guest.post(`/api/rooms/${priv.body.room.id}/join`, { invite: 'wrong-invite-code' })).body.code, 'invite_required');
    assert.equal((await guest.post(`/api/rooms/${priv.body.room.id}/join`, { invite: priv.body.inviteCode })).status, 200);
    assert.equal((await new Client(s.base).post(`/api/rooms/${id}/join`, {})).status, 401);
  });

  test('capacity, spectator overflow and lock', async () => {
    const host = await newUser(s.base);
    const room = (await host.post('/api/rooms', roomBody({ capacity: 8 }))).body.room;
    const sockets: WsClient[] = [];
    const roles: string[] = [];
    for (let i = 0; i < 8; i++) {
      const u = i === 0 ? host : await newUser(s.base);
      const { w, welcome } = await joinWs(s, u, room.id);
      sockets.push(w);
      roles.push(welcome.self.role);
    }
    // 6-musician mesh cap: first is host, then 5 musicians, the rest spectators
    assert.deepEqual(roles, ['host', 'musician', 'musician', 'musician', 'musician', 'musician', 'spectator', 'spectator']);
    const full = await (await newUser(s.base)).post(`/api/rooms/${room.id}/join`, { asSpectator: true });
    assert.equal(full.status, 403);
    assert.equal(full.body.code, 'room_full');
    assert.equal((await new Client(s.base).get('/api/rooms/' + room.id)).body.room.occupancy, 8);
    sockets.forEach((w) => w.close());

    // asSpectator=true and lock
    const r2 = (await host.post('/api/rooms', roomBody({ capacity: 4 }))).body.room;
    const h = await joinWs(s, host, r2.id);
    const spec = await joinWs(s, await newUser(s.base), r2.id, { asSpectator: true });
    assert.equal(spec.welcome.self.role, 'spectator');
    h.w.send({ t: 'room', locked: true });
    await h.w.next('room', (m) => m.room.locked);
    const late = await newUser(s.base);
    const locked = await late.post(`/api/rooms/${r2.id}/join`, {});
    assert.equal(locked.status, 403);
    assert.equal(locked.body.code, 'room_locked');
    assert.equal((await late.post(`/api/rooms/${r2.id}/join`, { asSpectator: true })).status, 200);
    assert.equal((await new Client(s.base).get('/api/rooms/' + r2.id)).body.room.locked, true);

    // host disconnects and is re-admitted to the locked room within the grace window
    h.w.close();
    await spec.w.next('peer-leave');
    const back = await joinWs(s, host, r2.id);
    assert.notEqual(back.welcome.self.role, 'spectator');
    back.w.close();
    spec.w.close();
  });

  test('tickets are single-use and verified', async () => {
    const host = await newUser(s.base);
    const room = (await host.post('/api/rooms', roomBody())).body.room;
    const j = (await host.post(`/api/rooms/${room.id}/join`, {})).body;
    const w1 = new WsClient(`${s.wsBase}/ws?ticket=${encodeURIComponent(j.ticket)}`);
    await w1.open();
    await w1.next('welcome');
    const w2 = new WsClient(`${s.wsBase}/ws?ticket=${encodeURIComponent(j.ticket)}`);
    await assert.rejects(w2.open(), /401/);
    const [body, sig] = j.ticket.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), role: 'host', nonce: 'x' })).toString('base64url') + '.' + sig;
    await assert.rejects(new WsClient(`${s.wsBase}/ws?ticket=${forged}`).open(), /401/);
    await assert.rejects(new WsClient(`${s.wsBase}/ws`).open(), /401/);
    // only /ws upgrades (other paths are answered by the static-assets layer without upgrading)
    await assert.rejects(new WsClient(`${s.wsBase}/nope`).open(), /status (404|200)/);
    // cross-site WebSocket hijacking guard
    const j2 = (await host.post(`/api/rooms/${room.id}/join`, {})).body;
    await assert.rejects(new WsClient(`${s.wsBase}/ws?ticket=${encodeURIComponent(j2.ticket)}`, { origin: 'https://evil.example' }).open(), /403/);
    w1.close();
  });

  test('tickets expire', async () => {
    const s2 = await start({ ticketTtlMs: 80 });
    try {
      const host = await newUser(s2.base);
      const room = (await host.post('/api/rooms', roomBody())).body.room;
      const j = (await host.post(`/api/rooms/${room.id}/join`, {})).body;
      const payload = JSON.parse(Buffer.from(j.ticket.split('.')[0], 'base64url').toString());
      assert.deepEqual(Object.keys(payload).sort(), ['exp', 'nonce', 'role', 'roomId', 'userId']);
      await sleep(120);
      await assert.rejects(new WsClient(`${s2.wsBase}/ws?ticket=${encodeURIComponent(j.ticket)}`).open(), /401/);
    } finally { await s2.close(); }
  });

  test('room create and join are rate limited', async () => {
    const s2 = await start({ rates: { roomCreate: { capacity: 2, windowMs: 600_000 }, join: { capacity: 2, windowMs: 60_000 } } });
    try {
      const c = await newUser(s2.base);
      const codes = [];
      for (let i = 0; i < 3; i++) codes.push((await c.post('/api/rooms', roomBody())).status);
      assert.deepEqual(codes, [201, 201, 429]);
      const id = (await c.get('/api/rooms')).body.rooms[0].id;
      const jc = [];
      for (let i = 0; i < 3; i++) jc.push((await c.post(`/api/rooms/${id}/join`, {})).status);
      assert.deepEqual(jc, [200, 200, 429]);
    } finally { await s2.close(); }
  });

  test('idle rooms become unlisted but survive', async () => {
    const s2 = await start({ idleUnlistMs: 1000 });
    try {
      const c = await newUser(s2.base);
      const r = (await c.post('/api/rooms', roomBody())).body;
      assert.equal((await c.get('/api/rooms')).body.rooms.length, 1);
      await sleep(1300);
      assert.equal((await c.get('/api/rooms')).body.rooms.length, 0);
      assert.equal((await c.get('/api/invites/' + r.inviteCode)).status, 200);
      const { w } = await joinWs(s2, c, r.room.id);
      assert.equal((await c.get('/api/rooms')).body.rooms.length, 1, 'relisted on activity');
      w.close();
    } finally { await s2.close(); }
  });
});

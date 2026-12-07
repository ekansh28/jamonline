import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client, joinWs, newUser, roomBody, sleep, start, type TestServer } from './helpers.ts';

let s: TestServer;
before(async () => { s = await start(); });
after(async () => { await s.close(); });

async function room(host: Client, o: Record<string, unknown> = {}) {
  return (await host.post('/api/rooms', roomBody(o))).body.room.id as string;
}

describe('websocket signaling', () => {
  test('welcome, peer-join, state, clock, peer-leave', async () => {
    const host = await newUser(s.base, { instruments: ['keys'] });
    const guest = await newUser(s.base);
    const id = await room(host, { bpm: 90 });
    const a = await joinWs(s, host, id);
    assert.equal(a.welcome.self.role, 'host');
    assert.equal(a.welcome.self.userId, host.user.id);
    assert.equal(a.welcome.self.instrument, 'keys');
    assert.match(a.welcome.self.color, /^#[0-9a-f]{6}$/);
    assert.deepEqual(a.welcome.peers, []);
    assert.equal(a.welcome.room.bpm, 90);
    assert.deepEqual(a.welcome.room.metronome, { running: false, startAt: 0 });

    const b = await joinWs(s, guest, id);
    assert.equal(b.welcome.self.role, 'musician');
    assert.deepEqual(b.welcome.peers.map((p) => p.id), [a.welcome.self.id]);
    assert.notEqual(b.welcome.self.color, a.welcome.self.color);
    const pj = await a.w.next('peer-join');
    assert.equal(pj.peer.id, b.welcome.self.id);

    b.w.send({ t: 'state', ready: true, instrument: 'bass', muted: true });
    const pu = await a.w.next('peer-update');
    assert.deepEqual([pu.peer.ready, pu.peer.instrument, pu.peer.muted], [true, 'bass', true]);
    b.w.send({ t: 'state', instrument: 'kazoo' });
    assert.equal((await b.w.next('error')).code, 'bad_message');

    const before = Date.now();
    b.w.send({ t: 'clock', c0: 123.5 });
    const clk = await b.w.next('clock');
    assert.equal(clk.c0, 123.5);
    assert.ok(clk.s >= before && clk.s <= Date.now());

    b.w.send({ t: 'stats', peerId: a.welcome.self.id, rttMs: 30, jitterMs: 2, lossPct: 0.1, relayed: false });
    b.w.send({ t: 'bogus' });
    assert.equal((await b.w.next('error')).code, 'bad_message');
    b.w.ws.send('not json');
    assert.equal((await b.w.next('error')).code, 'bad_json');

    b.w.close();
    assert.equal((await a.w.next('peer-leave')).peerId, b.welcome.self.id);
    a.w.close();
    // History is written after the welcome (off the join path); the leave closes the row.
    let hist = (await guest.get('/api/history')).body.sessions;
    for (let i = 0; i < 20 && hist[0]?.leftAt == null; i++) {
      await new Promise((r) => setTimeout(r, 50));
      hist = (await guest.get('/api/history')).body.sessions;
    }
    assert.equal(hist[0].roomId, id);
    assert.equal(hist[0].roomName, 'Test Room');
    assert.ok(hist[0].leftAt >= hist[0].joinedAt, 'leaving closes the history row');
  });

  test('signal is relayed only within the room, with server-set from', async () => {
    const [u1, u2, u3] = [await newUser(s.base), await newUser(s.base), await newUser(s.base)];
    const r1 = await room(u1);
    const r2 = await room(u3);
    const a = await joinWs(s, u1, r1);
    const b = await joinWs(s, u2, r1);
    const c = await joinWs(s, u3, r2);

    a.w.send({ t: 'signal', to: b.welcome.self.id, from: 'spoofed', data: { kind: 'offer', sdp: 'v=0', transport: 'codec', extra: 'x' } });
    const sig = await b.w.next('signal');
    assert.equal(sig.from, a.welcome.self.id);
    assert.deepEqual(sig.data, { kind: 'offer', sdp: 'v=0', transport: 'codec' });

    a.w.send({ t: 'signal', to: b.welcome.self.id, data: { kind: 'candidate', candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } } });
    assert.equal((await b.w.next('signal')).data.kind, 'candidate');

    // peer in another room is unreachable
    a.w.send({ t: 'signal', to: c.welcome.self.id, data: { kind: 'restart' } });
    assert.equal((await a.w.next('error')).code, 'no_such_peer');
    a.w.send({ t: 'signal', to: b.welcome.self.id, data: { kind: 'offer', sdp: 'v=0', transport: 'smoke-signals' } });
    assert.equal((await a.w.next('error')).code, 'bad_signal');
    await sleep(50);
    assert.ok(!c.w.has('signal'));
    [a, b, c].forEach((x) => x.w.close());
  });

  test('signal flood guard', async () => {
    const s2 = await start({ rates: { signal: { capacity: 5, windowMs: 10_000 } } });
    try {
      const [u1, u2] = [await newUser(s2.base), await newUser(s2.base)];
      const id = (await u1.post('/api/rooms', roomBody())).body.room.id;
      const a = await joinWs(s2, u1, id);
      const b = await joinWs(s2, u2, id);
      for (let i = 0; i < 8; i++) a.w.send({ t: 'signal', to: b.welcome.self.id, data: { kind: 'restart' } });
      assert.equal((await a.w.next('error')).code, 'rate_limited');
      await sleep(50);
      assert.equal(b.w.msgs.filter((m) => m.t === 'signal').length, 5);
      a.w.close(); b.w.close();
    } finally { await s2.close(); }
  });

  test('chat: trim, length cap, rate limit, history', async () => {
    const [u1, u2] = [await newUser(s.base), await newUser(s.base)];
    const id = await room(u1);
    const a = await joinWs(s, u1, id);
    const b = await joinWs(s, u2, id);
    a.w.send({ t: 'chat', text: '  hello‮ world  ' });
    const line = (await b.w.next('chat')).line;
    assert.equal(line.text, 'hello world');
    assert.equal(line.from, a.welcome.self.id);
    assert.equal(line.name, u1.user.displayName);
    await a.w.next('chat'); // sender gets own echo

    a.w.send({ t: 'chat', text: 'x'.repeat(501) });
    assert.equal((await a.w.next('error')).code, 'too_long');

    for (let i = 0; i < 6; i++) a.w.send({ t: 'chat', text: 'spam ' + i });
    assert.equal((await a.w.next('error')).code, 'rate_limited');
    await sleep(50);
    // 1 earlier + 4 more fit in the 5-per-3s bucket
    assert.equal(b.w.msgs.filter((m) => m.t === 'chat').length, 4);

    const c = await joinWs(s, await newUser(s.base), id);
    assert.equal(c.welcome.chat.length, 5);
    assert.equal(c.welcome.chat[0].text, 'hello world');
    [a, b, c].forEach((x) => x.w.close());
  });

  test('chat from a blocked user is filtered per recipient', async () => {
    const [u1, u2, u3] = [await newUser(s.base), await newUser(s.base), await newUser(s.base)];
    const id = await room(u1);
    const a = await joinWs(s, u1, id);
    const b = await joinWs(s, u2, id);
    const c = await joinWs(s, u3, id);
    assert.equal((await u2.post('/api/blocks', { userId: u1.user.id })).status, 204);
    a.w.send({ t: 'chat', text: 'can you hear me' });
    assert.equal((await c.w.next('chat')).line.text, 'can you hear me');
    await a.w.next('chat');
    await sleep(50);
    assert.ok(!b.w.has('chat'), 'blocker must not receive chat from blocked user');
    // history replay is filtered too
    b.w.close();
    await a.w.next('peer-leave');
    const b2 = await joinWs(s, u2, id);
    assert.equal(b2.welcome.chat.length, 0);
    const d = await joinWs(s, await newUser(s.base), id);
    assert.equal(d.welcome.chat.length, 1);
    [a, b2, c, d].forEach((x) => x.w.close());
  });

  test('moderation permissions: musician cannot kick, host can; kicked user is banned', async () => {
    const [h, m1, m2] = [await newUser(s.base), await newUser(s.base), await newUser(s.base)];
    const id = await room(h);
    const H = await joinWs(s, h, id);
    const A = await joinWs(s, m1, id);
    const B = await joinWs(s, m2, id);

    A.w.send({ t: 'mod', action: 'kick', peerId: B.welcome.self.id });
    assert.equal((await A.w.next('error')).code, 'forbidden');
    A.w.send({ t: 'room', bpm: 140 });
    assert.equal((await A.w.next('error')).code, 'forbidden');
    A.w.send({ t: 'metro', running: true });
    assert.equal((await A.w.next('error')).code, 'forbidden');
    A.w.send({ t: 'rec', active: true });
    assert.equal((await A.w.next('error')).code, 'forbidden');

    // host controls room state
    H.w.send({ t: 'room', bpm: 140, timeSig: [5, 4], intervalBars: 8 });
    const rm = await A.w.next('room');
    assert.deepEqual([rm.room.bpm, rm.room.timeSig, rm.room.intervalBars], [140, [5, 4], 8]);
    H.w.send({ t: 'room', timeSig: [4, 3] });
    assert.equal((await H.w.next('error')).code, 'bad_message');
    const t0 = Date.now();
    H.w.send({ t: 'metro', running: true });
    const mt = await A.w.next('room', (m) => m.room.metronome.running);
    assert.ok(mt.room.metronome.startAt >= t0 + 1400 && mt.room.metronome.startAt <= Date.now() + 1600);
    H.w.send({ t: 'metro', running: true, countIn: 1, clickAfter: false });
    const ci = await A.w.next('room', (m) => m.room.metronome.countIn === 1);
    assert.equal(ci.room.metronome.clickAfter, false);
    H.w.send({ t: 'metro', running: true, countIn: 3 });
    assert.equal((await H.w.next('error')).code, 'bad_message');
    H.w.send({ t: 'rec', active: true });
    const rec = await A.w.next('room', (m) => m.room.recording.active);
    assert.equal(rec.room.recording.by, H.welcome.self.id);

    // promote -> mod; mod can kick a musician but not the host; only host promotes
    H.w.send({ t: 'mod', action: 'promote', peerId: A.welcome.self.id });
    assert.equal((await B.w.next('peer-update', (m) => m.peer.id === A.welcome.self.id)).peer.role, 'mod');
    A.w.send({ t: 'mod', action: 'kick', peerId: H.welcome.self.id });
    assert.equal((await A.w.next('error')).code, 'forbidden');
    A.w.send({ t: 'mod', action: 'promote', peerId: B.welcome.self.id });
    assert.equal((await A.w.next('error')).code, 'forbidden');
    A.w.send({ t: 'mod', action: 'spectate', peerId: B.welcome.self.id });
    assert.equal((await H.w.next('peer-update', (m) => m.peer.id === B.welcome.self.id)).peer.role, 'spectator');

    H.w.send({ t: 'mod', action: 'kick', peerId: B.welcome.self.id });
    assert.equal((await B.w.next('kicked')).t, 'kicked');
    assert.equal((await B.w.waitClose()).code, 4001);
    assert.equal((await H.w.next('peer-leave')).peerId, B.welcome.self.id);
    const rejoin = await m2.post(`/api/rooms/${id}/join`, {});
    assert.equal(rejoin.status, 403);
    assert.equal(rejoin.body.code, 'banned');

    H.w.send({ t: 'mod', action: 'demote', peerId: A.welcome.self.id });
    assert.equal((await A.w.next('peer-update', (m) => m.peer.role === 'musician')).peer.id, A.welcome.self.id);
    H.w.close(); A.w.close();
  });

  test('host handover: oldest mod, else oldest musician', async () => {
    const [h, m1, m2, m3] = [await newUser(s.base), await newUser(s.base), await newUser(s.base), await newUser(s.base)];
    const id = await room(h);
    const H = await joinWs(s, h, id);
    const A = await joinWs(s, m1, id);
    const B = await joinWs(s, m2, id);
    const C = await joinWs(s, m3, id);
    H.w.send({ t: 'mod', action: 'promote', peerId: B.welcome.self.id });
    await A.w.next('peer-update');
    H.w.close();
    const up = await C.w.next('peer-update', (m) => m.peer.role === 'host');
    assert.equal(up.peer.id, B.welcome.self.id, 'mod wins over older musician');
    B.w.close();
    const up2 = await C.w.next('peer-update', (m) => m.peer.role === 'host');
    assert.equal(up2.peer.id, A.welcome.self.id, 'then the oldest musician');
    A.w.close(); C.w.close();
  });

  test('same user joining twice replaces the older socket', async () => {
    const [h, g] = [await newUser(s.base), await newUser(s.base)];
    const id = await room(h);
    const H = await joinWs(s, h, id);
    const G1 = await joinWs(s, g, id);
    await H.w.next('peer-join');
    const G2 = await joinWs(s, g, id);
    assert.equal((await G1.w.waitClose()).code, 4000);
    assert.equal((await H.w.next('peer-leave')).peerId, G1.welcome.self.id);
    assert.equal((await H.w.next('peer-join')).peer.id, G2.welcome.self.id);
    assert.equal(G2.welcome.peers.length, 1);
    assert.equal((await new Client(s.base).get('/api/rooms/' + id)).body.room.occupancy, 2);
    H.w.close(); G2.w.close();
  });
});

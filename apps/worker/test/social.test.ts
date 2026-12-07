import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { delayFit, measuredEstimate, regionDistance } from '../src/radar.ts';
import { Client, newUser, start, type TestServer } from './helpers.ts';

let s: TestServer;
before(async () => { s = await start(); });
after(async () => { await s.close(); });

describe('ice', () => {
  test('STUN only by default; auth required', async () => {
    assert.equal((await new Client(s.base).get('/api/ice')).status, 401);
    const u = await newUser(s.base);
    const r = await u.get('/api/ice');
    assert.deepEqual(r.body, { iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }], ttl: 21600 });
  });

  test('TURN REST credentials (coturn use-auth-secret format)', async () => {
    const s2 = await start({ turnSecret: 'turn-shared-secret', turnUrls: ['turn:turn.example.com:3478?transport=udp', 'turns:turn.example.com:5349'], stunUrls: ['stun:a', 'stun:b'] });
    try {
      const u = await newUser(s2.base);
      const now = Math.floor(Date.now() / 1000);
      const r = (await u.get('/api/ice')).body;
      assert.equal(r.ttl, 21600);
      assert.deepEqual(r.iceServers[0], { urls: ['stun:a', 'stun:b'] });
      const turn = r.iceServers[1];
      assert.deepEqual(turn.urls, ['turn:turn.example.com:3478?transport=udp', 'turns:turn.example.com:5349']);
      const [exp, uid] = turn.username.split(':');
      assert.equal(uid, u.user.id);
      assert.ok(Math.abs(Number(exp) - (now + 21600)) <= 2);
      assert.equal(turn.credential, createHmac('sha1', 'turn-shared-secret').update(turn.username).digest('base64'));
    } finally { await s2.close(); }
  });
});

describe('social', () => {
  test('friends: mutual add, incoming/outgoing, delete', async () => {
    const [a, b] = [await newUser(s.base), await newUser(s.base)];
    assert.equal((await a.post('/api/friends', { handle: b.user.handle })).status, 204);
    assert.deepEqual((await a.get('/api/friends')).body.friends.map((f: any) => [f.user.id, f.status]), [[b.user.id, 'outgoing']]);
    assert.deepEqual((await b.get('/api/friends')).body.friends.map((f: any) => [f.user.id, f.status]), [[a.user.id, 'incoming']]);
    await b.post('/api/friends', { handle: a.user.handle });
    assert.equal((await a.get('/api/friends')).body.friends[0].status, 'friends');
    assert.equal((await a.post('/api/friends', { handle: a.user.handle })).status, 400);
    assert.equal((await a.post('/api/friends', { handle: 'ghost_user' })).status, 404);
    assert.equal((await a.req('DELETE', '/api/friends/' + b.user.id)).status, 204);
    assert.equal((await b.get('/api/friends')).body.friends.length, 0);
  });

  test('blocking removes friendship and prevents re-adding', async () => {
    const [a, b] = [await newUser(s.base), await newUser(s.base)];
    await a.post('/api/friends', { handle: b.user.handle });
    await b.post('/api/friends', { handle: a.user.handle });
    assert.equal((await a.post('/api/blocks', { userId: b.user.id })).status, 204);
    assert.equal((await a.get('/api/friends')).body.friends.length, 0);
    assert.equal((await b.post('/api/friends', { handle: a.user.handle })).status, 404);
    assert.equal((await b.get('/api/users/' + a.user.handle)).status, 404);
    assert.equal((await a.post('/api/blocks', { userId: 'not a valid id!' })).status, 400);
  });

  test('reports are stored for moderators', async () => {
    const [a, b] = [await newUser(s.base), await newUser(s.base)];
    assert.equal((await a.post('/api/reports', { userId: b.user.id, reason: 'x' })).status, 400);
    assert.equal((await a.post('/api/reports', { userId: b.user.id, roomId: 'abcdefghijkl', reason: 'Abusive chat' })).status, 204);
    const [row] = await s.sql<any>(`SELECT * FROM reports WHERE target_id = '${b.user.id}'`);
    assert.equal(row.reporter_id, a.user.id);
    assert.equal(row.reason, 'Abusive chat');
  });

  test('bands and rehearsals are members-only', async () => {
    const [owner, member, outsider] = [await newUser(s.base), await newUser(s.base), await newUser(s.base)];
    const band = (await owner.post('/api/bands', { name: 'The Testers', description: 'we test' })).body.band;
    assert.equal(band.members[0].role, 'owner');
    assert.equal((await outsider.post(`/api/bands/${band.id}/members`, { handle: outsider.user.handle })).status, 403);
    assert.equal((await owner.post(`/api/bands/${band.id}/members`, { handle: member.user.handle })).status, 204);
    const mb = (await member.get('/api/bands')).body.bands;
    assert.equal(mb.length, 1);
    assert.deepEqual(mb[0].members.map((m: any) => m.role), ['owner', 'member']);
    assert.equal((await outsider.get('/api/bands')).body.bands.length, 0);

    const startsAt = Date.now() + 86_400_000;
    const rh = await member.post('/api/rehearsals', { bandId: band.id, title: 'Run the set', startsAt, durationMin: 90 });
    assert.equal(rh.status, 201);
    assert.deepEqual(rh.body.rehearsal, { id: rh.body.rehearsal.id, bandId: band.id, title: 'Run the set', startsAt, durationMin: 90, roomId: null });
    assert.equal((await outsider.post('/api/rehearsals', { bandId: band.id, title: 'Crash', startsAt, durationMin: 90 })).status, 403);
    assert.equal((await member.post('/api/rehearsals', { bandId: band.id, title: 'Bad', startsAt, durationMin: 5 })).status, 400);
    assert.equal((await owner.get('/api/rehearsals')).body.rehearsals.length, 1);
    assert.equal((await outsider.get('/api/rehearsals')).body.rehearsals.length, 0);
  });
});

describe('radar', () => {
  test('region distance matrix is symmetric', () => {
    const R = ['na-east', 'na-west', 'sa', 'eu-west', 'eu-central', 'ap-south', 'ap-east', 'oceania', 'africa'] as const;
    for (const a of R) for (const b of R) assert.equal(regionDistance(a, b), regionDistance(b, a));
    assert.equal(regionDistance('eu-west', 'eu-west'), 0);
    assert.equal(regionDistance('eu-west', null), -1);
  });

  test('scores compatible users, hides non-discoverable and blocked users', async () => {
    const s2 = await start();
    try {
      const prof = { region: 'eu-west', genres: ['jazz', 'funk'], instruments: ['keys'], skill: 'advanced', availability: 'weeknights evenings' };
      const me = await newUser(s2.base, prof);
      const great = await newUser(s2.base, { region: 'eu-west', genres: ['jazz', 'funk'], instruments: ['bass'], skill: 'advanced', availability: 'weeknights' });
      const same = await newUser(s2.base, { region: 'eu-central', genres: ['jazz'], instruments: ['keys'], skill: 'intermediate' });
      const far = await newUser(s2.base, { region: 'oceania', genres: ['metal'], instruments: ['drums'], skill: 'beginner' });
      const hidden = await newUser(s2.base, { ...prof, privacy: { discoverable: false } });
      const blocked = await newUser(s2.base, prof);
      const blocker = await newUser(s2.base, prof);
      const privateRegion = await newUser(s2.base, { ...prof, privacy: { showRegion: false } });
      await me.post('/api/blocks', { userId: blocked.user.id });
      await blocker.post('/api/blocks', { userId: me.user.id });

      const res = await me.get('/api/radar');
      assert.equal(res.status, 200);
      const ids = res.body.matches.map((m: any) => m.user.id);
      assert.ok(!ids.includes(me.user.id));
      assert.ok(!ids.includes(hidden.user.id));
      assert.ok(!ids.includes(blocked.user.id), 'blocked user excluded');
      assert.ok(!ids.includes(blocker.user.id), 'user who blocked me excluded');
      assert.equal(ids[0], great.user.id);
      const top = res.body.matches[0];
      assert.equal(top.regionDistance, 0);
      assert.ok(top.reasons.some((r: string) => /Same region/.test(r)));
      assert.ok(top.reasons.some((r: string) => /bass.*complements/.test(r)));
      assert.ok(top.reasons.some((r: string) => /jazz and funk/.test(r)));
      const byId = new Map(res.body.matches.map((m: any) => [m.user.id, m]));
      assert.ok((byId.get(great.user.id) as any).score > (byId.get(same.user.id) as any).score);
      assert.ok(!byId.has(far.user.id) || (byId.get(far.user.id) as any).score < (byId.get(same.user.id) as any).score);
      const pr = byId.get(privateRegion.user.id) as any;
      assert.equal(pr.regionDistance, -1);
      assert.equal(pr.user.region, null);
      assert.ok(!JSON.stringify(res.body).includes('pw_hash'));
    } finally { await s2.close(); }
  });

  test('measured delay: played-together beats same Cloudflare location beats region; hidden region gets no edge estimate', () => {
    const now = 1_000_000_000_000;
    const u = (o: any) => ({ show_region: 1, edge_colo: 'FRA', edge_rtt_ms: 12, edge_at: now - 1000, ...o });
    assert.deepEqual(measuredEstimate(u({}) as any, u({ edge_rtt_ms: 20 }) as any, null, now), { ms: 26, source: 'edge' });
    assert.deepEqual(measuredEstimate(u({}) as any, u({}) as any, 31, now), { ms: 31, source: 'played' });
    assert.equal(measuredEstimate(u({}) as any, u({ edge_colo: 'AMS' }) as any, null, now), null, 'different location');
    assert.equal(measuredEstimate(u({}) as any, u({ show_region: 0 }) as any, null, now), null, 'region hidden');
    assert.equal(measuredEstimate(u({ edge_at: now - 40 * 86400_000 }) as any, u({}) as any, null, now), null, 'stale probe');
    assert.ok(delayFit(15) > delayFit(30) && delayFit(30) > delayFit(45) && delayFit(45) > delayFit(70));
  });

  test('edge probe and played-together delay feed the radar', async () => {
    const s2 = await start();
    try {
      const prof = { region: 'eu-west', genres: ['jazz'], instruments: ['keys'], skill: 'advanced', privacy: { discoverable: true, showRegion: true } };
      const me = await newUser(s2.base, prof);
      const near = await newUser(s2.base, { ...prof, instruments: ['bass'] });
      const jammed = await newUser(s2.base, { ...prof, instruments: ['drums'] });
      assert.equal((await me.post('/api/me/edge', { rttMs: 'x' })).status, 400);
      for (const [c, rtt] of [[me, 10], [near, 14]] as const) {
        const r = await c.post('/api/me/edge', { rttMs: rtt });
        assert.equal(r.status, 200);
        assert.match(String(r.body.colo), /^[A-Z]{3}$/, 'local dev reports a Cloudflare location');
      }
      const lat = await me.post('/api/me/latency', { peers: [{ userId: jammed.user.id, ms: 40 }, { userId: me.user.id, ms: 5 }, { userId: 'nobody', ms: 9 }] });
      assert.equal(lat.status, 200);
      await jammed.post('/api/me/latency', { peers: [{ userId: me.user.id, ms: 50 }] });
      const rows = await s2.sql('SELECT a, b, ms, n FROM pair_latency');
      assert.equal(rows.length, 1, 'self and unknown users are ignored');
      assert.equal(rows[0].ms, 45);
      assert.equal(rows[0].n, 2);
      const res = await me.get('/api/radar');
      const by = new Map(res.body.matches.map((m: any) => [m.user.id, m]));
      const n = by.get(near.user.id) as any, j = by.get(jammed.user.id) as any;
      assert.equal(n.estSource, 'edge');
      assert.equal(n.estMs, 22);
      assert.ok(n.reasons.some((r: string) => /Measured: about 22 ms/.test(r)));
      assert.equal(j.estSource, 'played');
      assert.ok(j.reasons.some((r: string) => /played together: about 45 ms/.test(r)));
      assert.ok(n.score > j.score, 'closer by measurement ranks higher');
      assert.ok(!JSON.stringify(res.body).includes('edge_'), 'raw probe data is never sent');
    } finally { await s2.close(); }
  });
});

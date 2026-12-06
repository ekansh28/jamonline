import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client, newUser, roomBody, start, type TestServer } from './helpers.ts';

let s: TestServer;
before(async () => { s = await start(); });
after(async () => { await s.close(); });

const runCron = async () => {
  const r = await fetch(s.base + '/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*');
  assert.equal(r.status, 200, await r.text());
};

test('cron removes no-login profiles without a session, expired sessions, and reconciles room occupancy', async () => {
  const guest = new Client(s.base);
  const g = (await guest.post('/api/auth/guest', { displayName: 'Old guest' })).body.user;
  const fresh = new Client(s.base);
  const f = (await fresh.post('/api/auth/guest', { displayName: 'New guest' })).body.user;
  const host = await newUser(s.base);
  const room = (await host.post('/api/rooms', roomBody())).body.room;
  // the first profile's session has expired; pretend the room still shows people from a lost deploy
  await s.sql(`UPDATE users SET created_at = ${Date.now() - 26 * 3600_000} WHERE id IN ('${g.id}', '${f.id}')`);
  await s.sql(`UPDATE sessions SET expires_at = ${Date.now() - 1000} WHERE user_id = '${g.id}'`);
  await s.sql(`UPDATE rooms SET occupancy = 3, live_host = 'Ghost', last_active_at = ${Date.now() - 20 * 60_000} WHERE id = '${room.id}'`);
  assert.equal((await new Client(s.base).get('/api/rooms/' + room.id)).body.room.occupancy, 3);

  await runCron();

  assert.deepEqual((await guest.get('/api/me')).body, { user: null });
  assert.equal((await fresh.get('/api/me')).body.user.id, f.id);
  assert.equal((await s.sql<{ n: number }>(`SELECT COUNT(*) AS n FROM sessions WHERE user_id = '${g.id}'`))[0].n, 0);
  assert.equal((await s.sql<{ n: number }>(`SELECT COUNT(*) AS n FROM users WHERE id = '${g.id}'`))[0].n, 0);
  const r = (await new Client(s.base).get('/api/rooms/' + room.id)).body.room;
  assert.equal(r.occupancy, 0);
  assert.equal(r.hostName, host.user.displayName);
});

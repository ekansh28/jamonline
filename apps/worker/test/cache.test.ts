import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Client, newUser, roomBody, sleep, start, type TestServer } from './helpers.ts';

const servers: TestServer[] = [];
after(async () => { await Promise.all(servers.map((s) => s.close())); });

test('session memo: GETs reuse the lookup, but writes, logout and deletion take effect at once', async () => {
  const s = await start({ sessionCacheMs: 30_000 });
  servers.push(s);
  const c = new Client(s.base);
  await c.post('/api/auth/guest', { displayName: 'Before' });
  assert.equal((await c.get('/api/me')).body.user.displayName, 'Before');
  assert.equal((await c.req('PATCH', '/api/me', { displayName: 'After' })).status, 200);
  assert.equal((await c.get('/api/me')).body.user.displayName, 'After');

  const cookie = c.cookie;
  assert.equal((await c.get('/api/me')).body.user.displayName, 'After'); // memo filled
  await c.post('/api/auth/logout');
  c.cookie = cookie; // a copied cookie must stop working right after logout
  assert.equal((await c.get('/api/me')).body.user, null);

  const d = new Client(s.base);
  await d.post('/api/auth/guest', { displayName: 'Gone' });
  await d.get('/api/me');
  const dc = d.cookie;
  assert.equal((await d.post('/api/me/delete', {})).status, 204);
  d.cookie = dc;
  assert.equal((await d.get('/api/me')).body.user, null);
});

test('room list memo: answers are reused briefly, then refreshed', async () => {
  const s = await start({ roomListCacheMs: 600 });
  servers.push(s);
  const host = await newUser(s.base);
  const first = (await host.get('/api/rooms')).body.rooms.length;
  await host.post('/api/rooms', roomBody({ name: 'Fresh room' }));
  assert.equal((await host.get('/api/rooms')).body.rooms.length, first); // served from the memo
  await sleep(700);
  assert.equal((await host.get('/api/rooms')).body.rooms.length, first + 1);
});

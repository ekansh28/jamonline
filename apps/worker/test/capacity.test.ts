import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Client, joinWs, newUser, roomBody, start, type TestServer } from './helpers.ts';

const servers: TestServer[] = [];
after(async () => { await Promise.all(servers.map((s) => s.close())); });

test('capacity guard: daily join limit refuses new joins with a clear message', async () => {
  const s = await start({ dailyJoinLimit: 2 });
  servers.push(s);
  const host = await newUser(s.base);
  const room = (await host.post('/api/rooms', roomBody({ visibility: 'public' }))).body.room;
  assert.equal((await host.post(`/api/rooms/${room.id}/join`, {})).status, 200);
  const a = new Client(s.base);
  await a.post('/api/auth/guest', { displayName: 'A' });
  assert.equal((await a.post(`/api/rooms/${room.id}/join`, {})).status, 200);
  await new Promise((r) => setTimeout(r, 300)); // counter is written after the response
  const b = new Client(s.base);
  await b.post('/api/auth/guest', { displayName: 'B' });
  const r = await b.post(`/api/rooms/${room.id}/join`, {});
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'daily_limit');
  assert.match(r.body.error, /limit/);
});

test('capacity guard: max live people refuses newcomers but lets people in the room reconnect', async () => {
  const s = await start({ maxLivePeople: 2 });
  servers.push(s);
  const host = await newUser(s.base);
  const room = (await host.post('/api/rooms', roomBody({ visibility: 'public' }))).body.room;
  const g1 = new Client(s.base);
  await g1.post('/api/auth/guest', { displayName: 'One' });
  const w1 = await joinWs(s, host, room.id);
  const w2 = await joinWs(s, g1, room.id);
  // occupancy is mirrored to the Store when people connect
  for (let i = 0; i < 50 && (await s.sql<{ o: number }>(`SELECT occupancy AS o FROM rooms WHERE id = '${room.id}'`))[0].o < 2; i++) await new Promise((r) => setTimeout(r, 100));
  const g2 = new Client(s.base);
  await g2.post('/api/auth/guest', { displayName: 'Two' });
  const r = await g2.post(`/api/rooms/${room.id}/join`, {});
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'service_full');
  // already connected: reconnect allowed
  assert.equal((await g1.post(`/api/rooms/${room.id}/join`, {})).status, 200);
  w1.w.close(); w2.w.close();
});

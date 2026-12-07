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

test('room listing writes are coalesced: a burst of joins becomes one occupancy update', async () => {
  const s = await start({ mirrorDelayMs: 800 });
  servers.push(s);
  const host = await newUser(s.base);
  const room = (await host.post('/api/rooms', roomBody({ visibility: 'public' }))).body.room;
  const guests = await Promise.all([1, 2, 3].map(async (i) => { const g = new Client(s.base); await g.post('/api/auth/guest', { displayName: 'G' + i }); return g; }));
  const ws = [await joinWs(s, host, room.id)];
  for (const g of guests) ws.push(await joinWs(s, g, room.id));
  const occ = async () => (await s.sql<{ o: number }>(`SELECT occupancy AS o FROM rooms WHERE id = '${room.id}'`))[0].o;
  assert.equal(await occ(), 0, 'not written yet inside the window');
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await occ(), 4);
  const hist = await s.sql<{ n: number }>(`SELECT COUNT(*) AS n FROM history WHERE room_id = '${room.id}'`);
  assert.equal(hist[0].n, 4, 'each join still records history');
  for (const w of ws) w.w.close();
});

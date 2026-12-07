#!/usr/bin/env node
// WAN latency probe: run this on any machine (for example a VPS) to measure how far it is from the
// deployed Jamonline site, in the way the app actually talks to it.
//
//   node bench/wan-probe.mjs https://jamonline.<your-subdomain>.workers.dev
//
// Needs Node 22+ (built-in fetch and WebSocket), nothing to install. It reports:
//   1. which Cloudflare data centre answered (from /cdn-cgi/trace)
//   2. page and API round trips (median / p90 of 15 requests each)
//   3. WebSocket round trips to the room server, the path every clock sync and signaling message takes
//      (creates one temporary no-login profile and one private room; uses one join of the daily limit)
//   4. what that means for musicians: the WebSocket RTT is NOT audio latency (audio goes peer to peer),
//      but it bounds clock-sync accuracy (error <= RTT/2) and how fast people connect.
//
// Paste the printed report back into the project thread.

const base = (process.argv[2] ?? '').replace(/\/$/, '');
if (!/^https?:\/\//.test(base)) {
  console.error('Usage: node bench/wan-probe.mjs https://your-site.workers.dev');
  process.exit(1);
}
const N = 15;
const origin = new URL(base).origin;
let cookie = '';

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const fmt = (xs) => `median ${pct(xs, 0.5).toFixed(1)} ms · p90 ${pct(xs, 0.9).toFixed(1)} ms · min ${Math.min(...xs).toFixed(1)} ms`;

async function req(path, init = {}) {
  const headers = { 'x-jo': '1', origin, ...(cookie ? { cookie } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers };
  const r = await fetch(base + path, { ...init, headers, redirect: 'manual' });
  const set = r.headers.getSetCookie?.() ?? [];
  for (const c of set) {
    const kv = c.split(';')[0];
    const name = kv.split('=')[0];
    cookie = [...cookie.split('; ').filter((x) => x && !x.startsWith(name + '=')), kv].join('; ');
  }
  return r;
}

async function timeIt(path, n = N) {
  const xs = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    const r = await req(path);
    await r.arrayBuffer();
    xs.push(performance.now() - t);
  }
  return xs;
}

console.log(`Jamonline WAN probe · ${new Date().toISOString()} · target ${base}`);

// 1. Cloudflare edge
try {
  const t = await (await fetch(base + '/cdn-cgi/trace')).text();
  const kv = Object.fromEntries(t.trim().split('\n').map((l) => l.split('=')));
  console.log(kv.colo ? `Edge: Cloudflare ${kv.colo} · this machine seen in ${kv.loc} · HTTP ${kv.http} · TLS ${kv.tls}` : 'Edge: not served through Cloudflare (local run?)');
} catch (e) { console.log('Edge: /cdn-cgi/trace failed:', e.message); }

// 2. HTTP round trips (first request includes TLS setup, so warm up once)
await req('/').then((r) => r.arrayBuffer()).catch(() => {});
console.log(`Page (GET /):          ${fmt(await timeIt('/'))}`);
console.log(`API  (GET /api/rooms): ${fmt(await timeIt('/api/rooms'))}`);

// 3. Room WebSocket
try {
  let r = await req('/api/auth/guest', { method: 'POST', body: JSON.stringify({ displayName: 'Latency probe' }) });
  if (!r.ok) throw new Error(`profile: HTTP ${r.status} ${await r.text()}`);
  r = await req('/api/rooms', { method: 'POST', body: JSON.stringify({ name: 'Latency probe', mode: 'live', visibility: 'private', capacity: 2, bpm: 120, timeSig: [4, 4] }) });
  if (!r.ok) throw new Error(`room: HTTP ${r.status} ${await r.text()}`);
  const { room } = await r.json();
  const tJoin = performance.now();
  r = await req(`/api/rooms/${room.id}/join`, { method: 'POST', body: '{}' });
  if (!r.ok) throw new Error(`join: HTTP ${r.status} ${await r.text()}`);
  const { ticket, wsUrl } = await r.json();
  const wsBase = base.replace(/^http/, 'ws');
  const ws = new WebSocket(`${wsBase}${wsUrl}?ticket=${encodeURIComponent(ticket)}`, { headers: { origin, cookie } });
  const rtts = [];
  let welcomeMs = 0;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for the room')), 20_000);
    let sent = 0;
    const ping = () => { sent++; ws.send(JSON.stringify({ t: 'clock', c0: performance.now() })); };
    ws.onerror = (e) => reject(new Error('websocket error ' + (e.message ?? '')));
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      const m = JSON.parse(e.data);
      if (m.t === 'welcome') { welcomeMs = performance.now() - tJoin; ping(); }
      if (m.t === 'clock') {
        rtts.push(performance.now() - m.c0);
        if (sent < 30) setTimeout(ping, 100);
        else { clearTimeout(timer); resolve(); }
      }
    };
  });
  ws.close(1000, 'probe done');
  console.log(`Room join (API + socket + welcome): ${welcomeMs.toFixed(0)} ms`);
  console.log(`Room WebSocket RTT:    ${fmt(rtts)}`);
  const m = pct(rtts, 0.5);
  console.log(`→ Clock sync error bound about ±${(Math.min(...rtts) / 2).toFixed(1)} ms (best RTT / 2).`);
  console.log(m < 30 ? '→ The room server is close to this machine.' : m < 80 ? '→ The room server is in a nearby region.' : '→ The room server is far from this machine: the room object probably lives in another region (it is placed near whoever opened the room first).');
} catch (e) {
  console.log('Room WebSocket: failed:', e.message);
}

console.log('\nNote: musicians\' audio goes peer to peer (or via TURN), not through these servers. For audio latency to');
console.log('this machine, open a room in your browser and run: node bench/echo-bot.mjs <invite link>  (needs Playwright).');

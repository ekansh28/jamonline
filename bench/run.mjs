// Transport benchmark runner. Usage: node bench/run.mjs [--quick] [--out bench/results.json]
// Builds the bench page, serves it cross-origin-isolated, drives two Chrome pages per scenario.
import { build, preview } from 'vite';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const quick = args.includes('--quick');
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : here + 'results.json';
const DURATION = quick ? 8 : 20;
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? args[onlyIdx + 1] : null;

const scenarios = [
  { name: 'idle (engine only, no link)', idle: true },
  { name: 'A track Opus 10ms', transport: 'track' },
  { name: 'B codec Opus 2.5ms', transport: 'codec', frameUs: 2500 },
  { name: 'B codec Opus 5ms', transport: 'codec', frameUs: 5000 },
  { name: 'B codec Opus 10ms', transport: 'codec', frameUs: 10000 },
  { name: 'B codec 5ms +2% loss +3ms jitter (sim)', transport: 'codec', frameUs: 5000, loss: 0.02, jitterMs: 3 },
  { name: 'B codec 5ms +5% loss +10ms jitter (sim)', transport: 'codec', frameUs: 5000, loss: 0.05, jitterMs: 10 },
  { name: 'A track 10ms, two pages/contexts (drift)', transport: 'track', mode: 'pair' },
  { name: 'B codec 5ms, two pages/contexts (drift)', transport: 'codec', frameUs: 5000, mode: 'pair' },
];

function chromeCpuTicks() {
  // utime+stime per chrome process (renderers, GPU, audio/network utility processes), keyed by pid.
  const total = new Map();
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (!cmd.includes('chrome')) continue;
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      total.set(pid, Number(f[11]) + Number(f[12]));
    } catch { /* exited */ }
  }
  return total; // clock ticks (100/s)
}
function cpuDelta(a, b) {
  let d = 0;
  for (const [pid, t] of b) if (a.has(pid)) d += t - a.get(pid);
  return d;
}

function pair(fired, onsets) {
  // Each onset ↔ latest emission before it (within 400 ms; emissions are 500 ms apart).
  const lat = [];
  for (const o of onsets) {
    let best = null;
    for (const f of fired) if (f <= o && o - f < 400) best = f;
    if (best !== null) lat.push(o - best);
  }
  return lat;
}

const q = (s, p) => { if (!s.length) return null; const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);

async function metrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

await build({ configFile: here + 'vite.config.ts', logLevel: 'warn' });
const server = await preview({ configFile: here + 'vite.config.ts', preview: { port: 5199, strictPort: true } });
const base = 'http://localhost:5199/';

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
});
const version = browser.version();
const results = [];

for (const sc of scenarios.filter((s) => !only || s.name.includes(only))) {
  const context = await browser.newContext();
  const chan = 'b' + Math.random().toString(36).slice(2);
  const mk = async (role, mode) => {
    const p = await context.newPage();
    p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[${role}]`, m.text()); });
    p.on('pageerror', (e) => console.log(`[${role}] pageerror`, e.message));
    const qs = new URLSearchParams({ role, transport: sc.transport ?? 'track', frameUs: String(sc.frameUs ?? 5000), loss: String(sc.loss ?? 0), jitterMs: String(sc.jitterMs ?? 0), chan, mode });
    await p.goto(base + '?' + qs);
    const cdp = await context.newCDPSession(p);
    await cdp.send('Performance.enable');
    return { p, cdp };
  };
  const mode = sc.mode ?? 'loop';
  const rx = await mk('receiver', mode);
  const tx = mode === 'pair' ? await mk('sender', mode) : rx;
  const ok = await Promise.all([...new Set([rx, tx])].map(({ p }) => p.waitForFunction(() => window.benchReady || window.benchError, null, { timeout: 15000 }).then(() => p.evaluate(() => window.benchError))));
  if (ok.some(Boolean)) { console.log(sc.name, 'ERROR', ok); results.push({ name: sc.name, error: ok.filter(Boolean) }); await context.close(); continue; }
  const engineInfo = await tx.p.evaluate(() => window.engineInfo);
  const support = await tx.p.evaluate(() => window.codecSupport);

  if (!sc.idle) {
    await rx.p.waitForFunction(() => window.linkConnected, null, { timeout: 15000 });
    await tx.p.evaluate(() => window.startClicks());
    await new Promise((r) => setTimeout(r, 3000)); // warm-up: jitter buffer adapts, encoder settles
    await tx.p.evaluate(() => { window.fired.length = 0; });
    await rx.p.evaluate(() => { window.onsets.length = 0; });
  } else {
    await new Promise((r) => setTimeout(r, 3000));
  }
  const m0 = [await metrics(rx.cdp), await metrics(tx.cdp)];
  const c0 = chromeCpuTicks();
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, DURATION * 1000));
  const wall = (Date.now() - t0) / 1000;
  const c1 = chromeCpuTicks();
  const m1 = [await metrics(rx.cdp), await metrics(tx.cdp)];

  const row = { name: sc.name, durationSec: wall, engineInfo, codecSupport: support };
  row.cpuPctOfOneCore = r1((cpuDelta(c0, c1) / 100 / wall) * 100);
  const mt = (i) => ({ taskMsPerSec: r1(((m1[i].TaskDuration - m0[i].TaskDuration) * 1000) / wall), scriptMsPerSec: r1(((m1[i].ScriptDuration - m0[i].ScriptDuration) * 1000) / wall), heapMB: r1(m1[i].JSHeapUsedSize / 1048576) });
  row.mode = mode;
  row.receiverMain = mt(0);
  if (mode === 'pair') row.senderMain = mt(1);

  if (!sc.idle) {
    const fired = await tx.p.evaluate(() => window.fired);
    const onsets = await rx.p.evaluate(() => window.onsets);
    // loop mode: onsets are already exact latencies (same sample clock); pair mode: cross-page wall clock (unreliable, not reported)
    const lat = mode === 'loop' ? [...onsets].sort((a, b) => a - b) : [];
    const st = await rx.p.evaluate(() => window.receiverStats());
    const ss = await tx.p.evaluate(() => (window.senderStats ? window.senderStats() : null));
    Object.assign(row, {
      clicksSent: fired.length, clicksDetected: lat.length,
      latencyMs: { median: r1(q(lat, 0.5)), p05: r1(q(lat, 0.05)), p95: r1(q(lat, 0.95)), min: r1(lat[0]), max: r1(lat[lat.length - 1]) },
      recvTransport: st.recv,
      link: { rttMs: r1(st.link.rttMs), jitterMs: r1(st.link.jitterMs), lossPct: r1(st.link.lossPct), jitterBufferMs: r1(st.link.jitterBufferMs), concealedPct: r1(st.link.concealedPct), recvKbps: r1(st.link.recvKbps), relayed: st.link.relayed, candidates: `${st.link.localCandidateType}/${st.link.remoteCandidateType}` },
      codec: st.recv === 'codec' ? Object.fromEntries(Object.entries(st.codec).map(([k, v]) => [k, r1(v)])) : null,
      sender: ss,
    });
  }
  console.log(JSON.stringify(row));
  results.push(row);
  await context.close();
}

await browser.close();
server.httpServer.close();
writeFileSync(outFile, JSON.stringify({ when: new Date().toISOString(), chrome: version, host: { cpus: os.cpus().length, model: os.cpus()[0]?.model, memGB: Math.round(os.totalmem() / 2 ** 30) }, durationSec: DURATION, results }, null, 2));
console.log('wrote', outFile);
process.exit(0);

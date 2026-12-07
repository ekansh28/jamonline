// Multi-peer profiling (T5.5): CPU each participant's browser uses in a Live Jam room of 2 to 6 musicians.
// Every musician is a separate Chrome (fake audio), so a browser's CPU time (all its processes: page, audio
// worklet, codec worker, GPU, audio service) is that person's cost. Prints % of one core, averaged over everyone.
// Run: node bench/peers.mjs [baseUrl] [--sizes 2,3,4,6] [--secs 15] [--lowpower]
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const args = process.argv.slice(2);
const base = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:8787';
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const sizes = opt('--sizes', '2,3,4,6').split(',').map(Number);
const secs = Number(opt('--secs', '15'));
const lowPower = args.includes('--lowpower') ? 'on' : 'off';
const H = { 'x-jo': '1', 'content-type': 'application/json' };

async function procs(browser) {
  const s = await browser.newBrowserCDPSession();
  const { processInfo } = await s.send('SystemInfo.getProcessInfo');
  await s.detach();
  return processInfo;
}
async function cpu(browser) { return (await procs(browser)).reduce((a, p) => a + p.cpuTime, 0); }
const byType = (ps) => ps.reduce((m, p) => ((m[p.type] = (m[p.type] ?? 0) + p.cpuTime), m), {});

async function musician(i) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript((lp) => localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true, lowPower: lp })), lowPower);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${i}] pageerror`, e.message));
  return { browser, page };
}

const rows = [];
for (const n of sizes) {
  const people = [];
  for (let i = 0; i < n; i++) people.push(await musician(i));
  const host = people[0].page;
  await host.goto(base + '/rooms/new'); await host.waitForURL(/\/start/);
  await host.getByRole('textbox', { name: 'Your name' }).fill('P0'); await host.getByRole('button', { name: 'Continue' }).click(); await host.waitForURL(/\/rooms\/new/);
  const { room, inviteCode } = await (await host.request.post(base + '/api/rooms', { headers: H, data: { name: `Bench ${n}`, mode: 'live', visibility: 'private', capacity: 6, bpm: 100 } })).json();
  await host.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await host.getByRole('button', { name: 'Enter studio' }).click(); await host.waitForSelector('.studio');
  for (let i = 1; i < n; i++) {
    const p = people[i].page;
    await p.goto(`${base}/i/${inviteCode}`); await p.waitForURL(/\/r\//);
    await p.getByRole('textbox', { name: 'Your name' }).fill('P' + i); await p.getByRole('button', { name: /Join jam/ }).click(); await p.waitForSelector('.studio');
  }
  // Everyone connected to everyone, then let it settle.
  const linked = await Promise.all(people.map(({ page }) => page.waitForFunction((k) => [...document.querySelectorAll('.card-route')].filter((e) => /^Connected/.test(e.textContent)).length >= k, n - 1, { timeout: 40000 }).then(() => true, () => false)));
  await host.waitForTimeout(5000);
  const cdp = await host.context().newCDPSession(host); await cdp.send('Performance.enable');
  const pm = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  const m0 = await pm();
  const host0 = byType(await procs(people[0].browser));
  const t0 = await Promise.all(people.map(({ browser }) => cpu(browser)));
  const w0 = Date.now();
  await host.waitForTimeout(secs * 1000);
  const t1 = await Promise.all(people.map(({ browser }) => cpu(browser)));
  const wall = (Date.now() - w0) / 1000;
  const m1 = await pm();
  const host1 = byType(await procs(people[0].browser));
  const hostByProcess = Object.fromEntries(Object.keys(host1).map((k) => [k, +((100 * (host1[k] - (host0[k] ?? 0))) / wall).toFixed(1)]));
  const main = { task: +(100 * (m1.TaskDuration - m0.TaskDuration) / wall).toFixed(1), script: +(100 * (m1.ScriptDuration - m0.ScriptDuration) / wall).toFixed(1), style: +(100 * (m1.RecalcStyleDuration - m0.RecalcStyleDuration) / wall).toFixed(1), layout: +(100 * (m1.LayoutDuration - m0.LayoutDuration) / wall).toFixed(1) };
  const pct = t1.map((c, i) => (100 * (c - t0[i])) / wall);
  const avg = pct.reduce((a, b) => a + b, 0) / n;
  const row = { musicians: n, lowPower, allLinked: linked.every(Boolean), avgPctOfCore: +avg.toFixed(1), maxPctOfCore: +Math.max(...pct).toFixed(1), perLink: n > 1 ? +(avg / (n - 1)).toFixed(1) : null, hostMainThread: main, hostByProcess };
  rows.push(row);
  console.log(JSON.stringify(row));
  await Promise.all(people.map(({ browser }) => browser.close()));
}
console.table(rows);

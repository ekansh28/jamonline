// Run: node e2e/jank.e2e.mjs [baseUrl]   (measurement, not pass/fail)
// How much does a busy page (main-thread jank on both sides) hurt the low-latency audio path?
// Packet redundancy: a sender drops 10% of its audio packets on purpose. Without redundancy the
// listener loses ~10%; with redundancy the next packet's copy rebuilds almost every lost one.
const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs');
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); };

async function person(debug) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript((d) => { localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })); if (d) localStorage.setItem('jam.debug.v1', JSON.stringify(d)); }, debug);
  const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('pageerror', e.message)); return page;
}

async function run(jankMs) {
  const a = await person(null), b = await person(null);
  await a.goto(base + '/rooms/new'); await a.waitForURL(/\/start/);
  await a.getByRole('textbox', { name: 'Your name' }).fill('Lossy'); await a.getByRole('button', { name: 'Continue' }).click(); await a.waitForURL(/\/rooms\/new/);
  const { room, inviteCode } = await (await a.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Jank ' + jankMs, mode: 'live', visibility: 'private', capacity: 4 } })).json();
  await a.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await a.getByRole('button', { name: 'Enter studio' }).click(); await a.waitForSelector('.studio');
  await b.goto(`${base}/i/${inviteCode}`); await b.waitForURL(/\/r\//); await b.getByRole('textbox', { name: 'Your name' }).fill('Listener'); await b.getByRole('button', { name: /Join jam/ }).click(); await b.waitForSelector('.studio');
  await b.waitForFunction(() => [...document.querySelectorAll('.card-route')].some((e) => /^Connected/.test(e.textContent)), null, { timeout: 20000 });
  const jank = (p) => p.evaluate((ms) => { if (ms > 0) setInterval(() => { const t = performance.now(); while (performance.now() - t < ms); }, 100); }, jankMs);
  await jank(a); await jank(b);
  await b.waitForTimeout(15000);
  await b.getByRole('button', { name: 'Connection details' }).click();
  const row = b.locator('.path-table tbody tr', { hasText: 'Lossy' });
  const loss = Number(((await row.locator('td').nth(3).textContent()) ?? '').replace(/[^0-9.]/g, ''));
  const route = await row.locator('td').nth(5).textContent();
  const buffer = await row.locator('td').nth(4).textContent();
  const delay = await row.locator('td').nth(0).textContent();
  await a.context().close(); await b.context().close();
  return { loss, route, buffer, delay };
}

for (const ms of [0, 20, 40]) console.log(`main-thread busy ${ms} ms of every 100 ms:`, JSON.stringify(await run(ms)));
await browser.close();

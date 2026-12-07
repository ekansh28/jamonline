// Listener broadcast tree: a host plus N listeners (default 5). The first listener mixes, the rest are
// fed through other listeners at most 3 per node. Checks every listener hears audio and the host only
// connects to the mix node. Run: node e2e/tree.e2e.mjs [baseUrl] [listeners]
const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs');
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const N = Number(process.argv[3] ?? 5);
let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
async function person(l) { const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] }); const p = await ctx.newPage(); p.on('pageerror', (e) => console.log(l, 'pageerror', e.message)); p.on('console', (m) => { if (m.type() === 'error' || m.type()==='warning') console.log(l, m.text()); }); return p; }
const host = await person('host');
await host.goto(base + '/rooms/new'); await host.waitForURL(/\/start/);
await host.getByRole('textbox', { name: 'Your name' }).fill('Host'); await host.getByRole('button', { name: 'Continue' }).click(); await host.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await host.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Tree', mode: 'live', visibility: 'private', capacity: 10 } })).json();
await host.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await host.getByRole('button', { name: 'Enter studio' }).click(); await host.waitForSelector('.studio');
const ls = [];
for (let i = 0; i < N; i++) {
  const l = await person('L' + i); await l.goto(`${base}/i/${inviteCode}?listen=1`); await l.waitForURL(/listen=1/);
  await l.getByRole('textbox', { name: 'Your name' }).fill('L' + i); await l.getByRole('button', { name: 'Listen to the jam' }).click(); await l.waitForSelector('.studio'); ls.push(l);
}
await host.waitForTimeout(8000);
await host.getByRole('button', { name: 'Connection details' }).click(); await host.waitForTimeout(500);
const rows = await host.locator('.path-table tbody tr').allTextContents();
ok(`host sees ${N} listeners`, Number(await host.locator('.audience-count').textContent().catch(() => '0')) === N);
ok('host connects only to the mix node', rows.length === 1, rows.join(' | '));
await host.keyboard.press('Escape');
for (const [i, l] of ls.entries()) {
  const lvl = await l.evaluate(async () => { let m = 0; for (let k = 0; k < 30; k++) { const f = document.querySelector('.strip-master .meter-fill'); m = Math.max(m, Number(getComputedStyle(f).getPropertyValue('--lvl')) || 0); await new Promise((r) => setTimeout(r, 50)); } return m; });
  await l.getByRole('button', { name: 'Connection details' }).click(); await l.waitForTimeout(300);
  const lr = await l.locator('.path-table tbody tr').allTextContents();
  ok(`listener ${i} hears the band`, lvl > 0.05, `master ${lvl.toFixed(2)}`);
  ok(`listener ${i} has at most 1 parent + 3 children`, lr.length <= (i === 0 ? 4 : 4), lr.map((r) => r.trim().split(/\d/)[0]).join(', '));
  await l.keyboard.press('Escape');
}
// The mix node leaves: the next listener takes over and everyone still hears the band.
await ls[0].context().close();
await host.waitForTimeout(12000);
for (const [i, l] of ls.slice(1).entries()) {
  const lvl = await l.evaluate(async () => { let m = 0; for (let k = 0; k < 40; k++) { const f = document.querySelector('.strip-master .meter-fill'); m = Math.max(m, Number(getComputedStyle(f).getPropertyValue('--lvl')) || 0); await new Promise((r) => setTimeout(r, 50)); } return m; });
  ok(`after the mix node left, listener ${i + 1} still hears the band`, lvl > 0.05, `master ${lvl.toFixed(2)}`);
}
await browser.close();
process.exit(fails ? 1 : 0);

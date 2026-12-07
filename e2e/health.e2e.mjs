// Jam health line: shows how tight the jam is, then names a musician whose audio drops out.
// Cara's sender drops 12% of packets with redundancy off (test hook in localStorage 'jam.debug.v1').
// Run: node e2e/health.e2e.mjs [baseUrl]
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${n} ${x}`); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
async function person(debug) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript((d) => { localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })); if (d) localStorage.setItem('jam.debug.v1', JSON.stringify(d)); }, debug);
  const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('pageerror', e.message)); return page;
}
const a = await person(null), b = await person(null), c = await person({ red: 'off', drop: 0.12 });
await a.goto(base + '/rooms/new'); await a.waitForURL(/\/start/);
await a.getByRole('textbox', { name: 'Your name' }).fill('Alice'); await a.getByRole('button', { name: 'Continue' }).click(); await a.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await a.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Health', mode: 'live', visibility: 'private', capacity: 4, bpm: 100 } })).json();
await a.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await a.getByRole('button', { name: 'Enter studio' }).click(); await a.waitForSelector('.studio');
const join = async (p, name) => { await p.goto(`${base}/i/${inviteCode}`); await p.waitForURL(/\/r\//); await p.getByRole('textbox', { name: 'Your name' }).fill(name); await p.getByRole('button', { name: /Join jam/ }).click(); await p.waitForSelector('.studio'); };
await join(b, 'Bob');
const first = await a.waitForFunction(() => { const t = document.querySelector('.jam-health')?.textContent ?? ''; return /Bob|everyone/.test(t) && !/Measuring/.test(t) ? t : null; }, null, { timeout: 20000 }).then((h) => h.jsonValue(), () => '');
ok('health line names Bob with a delay once measured', /Bob (is )?\d+ ms/.test(first), `(${first})`);
await a.locator('.studio-work').screenshot({ path: '/tmp/mix/health-ok.png' });
await join(c, 'Cara'); // Cara's sender drops 12% of packets
const drop = await a.waitForFunction(() => { const t = document.querySelector('.jam-health')?.textContent ?? ''; return /Cara's audio is dropping out/.test(t) ? t : null; }, null, { timeout: 25000 }).then((h) => h.jsonValue(), () => '');
ok('dropouts are named first', /^Jam health: Cara's audio is dropping out \(\d/.test(drop), `(${drop || await a.locator('.jam-health').textContent().catch(() => '')})`);
const health = a.locator('.jam-health');
await health.getByRole('button', { name: /more/ }).click();
ok('"more" lists the others', /Bob/.test(await health.textContent()), `(${await health.textContent()})`);
await a.locator('.studio-work').screenshot({ path: '/tmp/mix/health-drop.png' });
await health.getByRole('button', { name: 'Details' }).click();
ok('Details opens the connection dialog', await a.locator('.path-table').waitFor({ timeout: 3000 }).then(() => true, () => false));
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

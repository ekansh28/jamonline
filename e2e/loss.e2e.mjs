// Run: node e2e/loss.e2e.mjs [baseUrl]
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

async function run(red) {
  const a = await person({ red, drop: 0.1 }), b = await person(null);
  await a.goto(base + '/rooms/new'); await a.waitForURL(/\/start/);
  await a.getByRole('textbox', { name: 'Your name' }).fill('Lossy'); await a.getByRole('button', { name: 'Continue' }).click(); await a.waitForURL(/\/rooms\/new/);
  const { room, inviteCode } = await (await a.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Loss ' + (red ?? 'auto'), mode: 'live', visibility: 'private', capacity: 4 } })).json();
  await a.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await a.getByRole('button', { name: 'Enter studio' }).click(); await a.waitForSelector('.studio');
  await b.goto(`${base}/i/${inviteCode}`); await b.waitForURL(/\/r\//); await b.getByRole('textbox', { name: 'Your name' }).fill('Listener'); await b.getByRole('button', { name: /Join jam/ }).click(); await b.waitForSelector('.studio');
  await b.waitForFunction(() => [...document.querySelectorAll('.card-route')].some((e) => /^Connected/.test(e.textContent)), null, { timeout: 20000 });
  await b.waitForTimeout(12000);
  await b.getByRole('button', { name: 'Connection details' }).click();
  const row = b.locator('.path-table tbody tr', { hasText: 'Lossy' });
  const loss = Number(((await row.locator('td').nth(3).textContent()) ?? '').replace(/[^0-9.]/g, ''));
  const route = await row.locator('td').nth(5).textContent();
  await a.context().close(); await b.context().close();
  return { loss, route };
}

const off = await run('off');
ok('without redundancy the listener loses about 10%', off.loss >= 5 && off.loss <= 15, `(${off.loss} %, ${off.route})`);
const on = await run('on');
ok('with redundancy almost every lost packet is rebuilt', on.loss < 3, `(${on.loss} %, ${on.route})`);
const auto = await run(undefined);
ok('automatic mode switches redundancy on after the first loss reports', auto.loss < 4, `(${auto.loss} %, ${auto.route})`);
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

// Low power profile: Bob plays with low power on (10 ms mono frames, calmer visuals); Alice must still hear him
// cleanly, and Bob's page must show the profile. Prints received bitrate for both directions for comparison.
// Run: node e2e/lowpower.e2e.mjs [baseUrl]
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${n} ${x}`); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
async function person(lowPower) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript((lp) => localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true, lowPower: lp })), lowPower);
  const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('pageerror', e.message)); return page;
}
const a = await person('off'), b = await person('on');
await a.goto(base + '/rooms/new'); await a.waitForURL(/\/start/);
await a.getByRole('textbox', { name: 'Your name' }).fill('Alice'); await a.getByRole('button', { name: 'Continue' }).click(); await a.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await a.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Low power', mode: 'live', visibility: 'private', capacity: 4, bpm: 100 } })).json();
await a.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await a.getByRole('button', { name: 'Enter studio' }).click(); await a.waitForSelector('.studio');
await b.goto(`${base}/i/${inviteCode}`); await b.waitForURL(/\/r\//); await b.getByRole('textbox', { name: 'Your name' }).fill('Bob'); await b.getByRole('button', { name: /Join jam/ }).click(); await b.waitForSelector('.studio');
await a.waitForFunction(() => [...document.querySelectorAll('.card-route')].some((e) => /^Connected/.test(e.textContent)), null, { timeout: 20000 });
await a.waitForTimeout(8000);
ok('Bob\'s page runs in low power', await b.evaluate(() => document.documentElement.classList.contains('low-power')));
ok('Alice\'s page does not', !(await a.evaluate(() => document.documentElement.classList.contains('low-power'))));
const peak = await a.evaluate(() => new Promise((res) => {
  const fill = [...document.querySelectorAll('.strip')].find((e) => /Bob/.test(e.textContent))?.querySelector('.meter-fill');
  let m = 0; const t0 = performance.now();
  const f = () => { m = Math.max(m, Number(getComputedStyle(fill).getPropertyValue('--lvl')) || 0); if (performance.now() - t0 < 2000) requestAnimationFrame(f); else res(m); };
  requestAnimationFrame(f);
}));
ok('Alice hears Bob', peak > 0.2, `meter ${peak.toFixed(2)}`);
const row = async (p, who) => {
  await p.getByRole('button', { name: 'Connection details' }).first().click();
  const r = p.locator('.path-table tbody tr', { hasText: who });
  const cells = await r.locator('td').allTextContents();
  const foot = await p.locator('.overview-foot').textContent();
  await p.keyboard.press('Escape');
  return { cells, foot };
};
const ra = await row(a, 'Bob'), rb = await row(b, 'Alice');
console.log('Alice sees Bob:', ra.cells.join(' | '));
console.log('Bob sees Alice:', rb.cells.join(' | '));
const lossA = Number((ra.cells[3] ?? '').replace(/[^0-9.]/g, ''));
ok('Bob\'s mono 10 ms stream arrives cleanly', lossA < 1 && /low-latency/.test(ra.cells[5] ?? ''), `(loss ${lossA} %, ${ra.cells[5]})`);
ok('Bob\'s details say low power', /Low power/.test(rb.foot ?? ''), rb.foot);
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

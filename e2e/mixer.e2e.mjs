// Mixer console: two musicians, A's mix. Checks that strip settings (fader, pan, mute) survive hiding and
// showing the mixer, that meters fall smoothly (no flicker) and hold their peak, and saves before/after shots.
// Run: node e2e/mixer.e2e.mjs [baseUrl] [shotPrefix]
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const prefix = process.argv[3] ?? '/tmp/mix/mixer';
const results = [];
const ok = (name, cond, extra = '') => { results.push([name, !!cond, extra]); console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); };
const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
async function user(name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'], deviceScaleFactor: 1 });
  await ctx.addInitScript(() => { if (!localStorage.getItem('jam.audio.v1')) localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${name}] pageerror`, e.message));
  await page.goto(base + '/');
  return { ctx, page };
}
const a = await user('a');
const b = await user('b');
await a.page.goto(base + '/rooms/new');
await a.page.getByRole('textbox', { name: 'Your name' }).fill('Alice'); await a.page.getByRole('button', { name: 'Continue' }).click(); await a.page.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await a.page.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Mixer test', mode: 'live', visibility: 'private', capacity: 4, bpm: 96, timeSig: [4, 4] } })).json();
await a.page.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await a.page.getByRole('button', { name: 'Enter studio' }).click(); await a.page.waitForSelector('.studio');
await b.page.goto(`${base}/i/${inviteCode}`); await b.page.waitForURL(/\/r\//); await b.page.getByRole('textbox', { name: 'Your name' }).fill('Bob'); await b.page.getByRole('button', { name: /Join jam/ }).click(); await b.page.waitForSelector('.studio');
await a.page.waitForSelector('[aria-label="Bob volume"]', { timeout: 20000 });
await a.page.waitForTimeout(2500);
const mixer = a.page.locator('.studio-mixer');
await mixer.screenshot({ path: prefix + '-1440.png' });

// Meter ballistics: sample Bob's meter level every frame for 3 s.
const trace = await a.page.evaluate(() => new Promise((res) => {
  const fill = [...document.querySelectorAll('.strip')].find((e) => /Bob/.test(e.textContent))?.querySelector('.meter-fill');
  const out = []; const t0 = performance.now();
  const f = () => { out.push(Number(getComputedStyle(fill).getPropertyValue('--lvl')) || 0); if (performance.now() - t0 < 3000) requestAnimationFrame(f); else res(out); };
  requestAnimationFrame(f);
}));
let maxDrop = 0, reversals = 0;
for (let i = 2; i < trace.length; i++) {
  maxDrop = Math.max(maxDrop, trace[i - 1] - trace[i]);
  if ((trace[i] - trace[i - 1]) * (trace[i - 1] - trace[i - 2]) < -1e-6) reversals++;
}
ok('meter moves', Math.max(...trace) > 0.2, `max ${Math.max(...trace).toFixed(2)}`);
ok('meter falls smoothly (largest one-frame drop < 0.06 of the scale)', maxDrop < 0.06, `drop ${maxDrop.toFixed(3)}, reversals ${reversals} in ${trace.length} frames`);
ok('meter shows a peak-hold line', await a.page.locator('.strip .meter-peak').count() > 0);

// Change Bob's fader, pan and mute, hide and show the mixer: the controls must still say the same thing.
const vol = a.page.getByRole('slider', { name: 'Bob volume' });
await vol.focus(); for (let i = 0; i < 12; i++) await vol.press('ArrowDown');
const pan = a.page.getByRole('slider', { name: 'Bob pan' });
await pan.focus(); for (let i = 0; i < 6; i++) await pan.press('ArrowLeft');
await a.page.getByRole('button', { name: 'Mute Bob' }).click();
const master = a.page.getByRole('slider', { name: 'Master volume' });
await master.focus(); for (let i = 0; i < 4; i++) await master.press('ArrowDown');
const before = { v: await vol.getAttribute('aria-valuenow'), p: await pan.getAttribute('aria-valuenow'), m: await a.page.getByRole('button', { name: 'Mute Bob' }).getAttribute('aria-pressed'), master: await master.getAttribute('aria-valuenow') };
await a.page.keyboard.press('Escape');
await a.page.locator('body').click({ position: { x: 5, y: 5 } });
await a.page.keyboard.press('x'); await a.page.waitForTimeout(200);
await a.page.keyboard.press('x'); await a.page.waitForSelector('[aria-label="Bob volume"]');
const after = { v: await vol.getAttribute('aria-valuenow'), p: await pan.getAttribute('aria-valuenow'), m: await a.page.getByRole('button', { name: 'Mute Bob' }).getAttribute('aria-pressed'), master: await master.getAttribute('aria-valuenow') };
ok('fader, pan, mute and master survive hiding the mixer', JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

// Settings survive a reload (stored per name).
await a.page.reload();
await a.page.getByRole('button', { name: /Enter studio|Join jam|Rejoin/ }).click({ timeout: 10000 }).catch(() => {});
await a.page.waitForSelector('[aria-label="Bob volume"]', { timeout: 20000 });
const reload = { v: await vol.getAttribute('aria-valuenow'), p: await pan.getAttribute('aria-valuenow') };
ok('Bob\'s fader and pan come back after a reload', reload.v === before.v && reload.p === before.p, JSON.stringify(reload));
await a.page.waitForTimeout(1500);
await mixer.screenshot({ path: prefix + '-after-1440.png' });
// Phone: Bob reloads on a narrow screen and opens the mixer.
await b.page.setViewportSize({ width: 390, height: 844 });
await b.page.reload();
await b.page.getByRole('button', { name: /Enter studio|Join jam|Rejoin/ }).click({ timeout: 10000 }).catch(() => {});
await b.page.waitForSelector('[aria-label="Alice volume"]', { timeout: 20000 }).catch(() => {});
if (!(await b.page.locator('.studio-mixer').count())) await b.page.getByRole('button', { name: /Show mixer/ }).click();
await b.page.waitForTimeout(1200);
await b.page.screenshot({ path: prefix + '-390.png' });
// Opening the mixer must bring it into view, and its bottom must clear the fixed control dock.
await b.page.getByRole('button', { name: /Hide mixer/ }).first().click();
await b.page.getByRole('button', { name: /Show mixer/ }).click();
await b.page.waitForTimeout(700);
await b.page.screenshot({ path: prefix + '-390-open.png' });
const seen = await b.page.evaluate(() => { const m = document.querySelector('.studio-mixer').getBoundingClientRect(); const d = document.querySelector('.dock').getBoundingClientRect(); return { top: Math.round(m.top), dock: Math.round(d.top) }; });
ok('phone: tapping Mixer scrolls the faders into view above the dock', seen.top >= 0 && seen.top < seen.dock - 380, JSON.stringify(seen));
await b.page.evaluate(() => { for (let e = document.querySelector('.studio-mixer'); e; e = e.parentElement) e.scrollTop = e.scrollHeight; window.scrollTo(0, document.documentElement.scrollHeight); });
await b.page.waitForTimeout(300);
const end = await b.page.evaluate(() => { const m = document.querySelector('.studio-mixer').getBoundingClientRect(); const d = document.querySelector('.dock').getBoundingClientRect(); return { bottom: Math.round(m.bottom), dock: Math.round(d.top) }; });
ok('phone: scrolled to the end, the mixer clears the dock', end.bottom <= end.dock + 1, JSON.stringify(end));
await browser.close();
const failed = results.filter((r) => !r[1]).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

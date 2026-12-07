// Run: node e2e/countin.e2e.mjs [baseUrl]
// The host counts in; both musicians see the same beat numbers on the shared clock, then the count-in ends.
const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs');
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); };
async function person() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript(() => localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })));
  const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('pageerror', e.message)); return page;
}
const host = await person(), guest = await person();
await host.goto(base + '/rooms/new'); await host.waitForURL(/\/start/);
await host.getByRole('textbox', { name: 'Your name' }).fill('Host'); await host.getByRole('button', { name: 'Continue' }).click(); await host.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await host.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Count', mode: 'live', visibility: 'private', capacity: 4, bpm: 120 } })).json();
await host.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await host.getByRole('button', { name: 'Enter studio' }).click(); await host.waitForSelector('.studio');
await guest.goto(`${base}/i/${inviteCode}`); await guest.waitForURL(/\/r\//); await guest.getByRole('textbox', { name: 'Your name' }).fill('Guest'); await guest.getByRole('button', { name: /Join jam/ }).click(); await guest.waitForSelector('.studio');
await guest.waitForTimeout(2500); // clock sync

ok('guest has no count-in button', (await guest.getByRole('button', { name: /^Count in/ }).count()) === 0);
await host.getByRole('button', { name: /^Count in/ }).click();
const watch = (p) => p.evaluate(async () => {
  const seen = [];
  const t0 = performance.now();
  while (performance.now() - t0 < 5000) {
    const label = document.querySelector('.count-in-label')?.textContent ?? null;
    const beat = document.querySelector('.count-in-beat')?.textContent ?? null;
    const v = label === null ? 'done' : beat ? beat : label;
    if (seen.at(-1)?.v !== v) seen.push({ v, at: Date.now() });
    await new Promise((r) => setTimeout(r, 10));
  }
  return seen;
});
const [h, g] = await Promise.all([watch(host), watch(guest)]);
const seq = (s) => s.map((x) => x.v).join(' ');
console.log('host :', seq(h)); console.log('guest:', seq(g));
const want = /Get ready 1 2 3 4 done$/;
ok('host sees Get ready, 1 2 3 4, then done', want.test(seq(h)));
ok('guest sees Get ready, 1 2 3 4, then done', want.test(seq(g)));
const at = (s, v) => s.find((x) => x.v === v)?.at;
const skew = Math.max(...['1', '2', '3', '4', 'done'].map((v) => Math.abs((at(h, v) ?? 0) - (at(g, v) ?? 1e9))));
ok('both see each beat within 60 ms of each other', skew < 60, `(worst ${skew} ms)`);
const b1 = at(h, '1'), b4 = at(h, '4');
ok('beats are 500 ms apart at 120 BPM', b1 && b4 && Math.abs((b4 - b1) / 3 - 500) < 40, `(${b1 && b4 ? ((b4 - b1) / 3).toFixed(0) : '?'} ms)`);
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

// Measured-delay matchmaking: before two people play, Jam Radar can only guess from regions (or the shared
// Cloudflare location); after a short jam it shows the delay they actually had.
// Run: node e2e/matchmaking.e2e.mjs [baseUrl]
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${n} ${x}`); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const H = { 'x-jo': '1', 'content-type': 'application/json' };
const tag = Date.now().toString(36).slice(-4);
async function person(name, instruments) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript(() => localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })));
  const p = await ctx.newPage(); p.on('pageerror', (e) => console.log('pageerror', e.message));
  await p.goto(base + '/rooms/new'); await p.waitForURL(/\/start/);
  await p.getByRole('textbox', { name: 'Your name' }).fill(name); await p.getByRole('button', { name: 'Continue' }).click(); await p.waitForURL(/\/rooms\/new/);
  const r = await p.request.patch(base + '/api/me', { headers: H, data: { region: 'eu-west', genres: ['jazz'], instruments, availability: 'mm' + tag, privacy: { discoverable: true, showRegion: true } } });
  if (!r.ok()) console.log('patch', r.status(), await r.text());
  return p;
}
const a = await person('Alice' + tag, ['keys']), b = await person('Bob' + tag, ['bass']);
const card = async (who) => {
  await a.goto(base + '/radar');
  const c = a.locator('.match', { hasText: who });
  await c.waitFor({ timeout: 8000 });
  return (await c.textContent()).replace(/\s+/g, ' ');
};
const before = await card('Bob' + tag);
console.log('before:', before.slice(0, 260));
ok('before playing: no "played together" delay', !/played/.test(before));

const cr = await a.request.post(base + '/api/rooms', { headers: H, data: { name: 'Match test', mode: 'live', visibility: 'private', capacity: 4, bpm: 100 } });
const crb = await cr.json(); if (!cr.ok()) console.log('create', cr.status(), JSON.stringify(crb));
const { room, inviteCode } = crb;
await a.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await a.getByRole('button', { name: 'Enter studio' }).click(); await a.waitForSelector('.studio');
await b.goto(`${base}/i/${inviteCode}`); await b.waitForURL(/\/r\//); await b.getByRole('button', { name: /Join jam|Enter studio/ }).click(); await b.waitForSelector('.studio');
await a.waitForFunction(() => [...document.querySelectorAll('.strip-lat')].some((e) => /\d+ ms/.test(e.textContent)), null, { timeout: 20000 });
await a.waitForTimeout(9000);
const shown = await a.locator('.strip-lat').first().textContent();
await a.getByRole('button', { name: /Leave/ }).first().click();
await a.waitForURL((u) => !/\/r\//.test(u.pathname), { timeout: 10000 }).catch(() => {});
await a.waitForTimeout(800);
const after = await card('Bob' + tag);
console.log('after:', after.slice(0, 260), '| in-room delay was', shown);
const m = after.match(/About (\d+) ms apart/);
ok('after playing: radar shows the delay you had', !!m && /measured when you played/.test(after), m?.[0] ?? '');
ok('it matches what the mixer showed (within 25 ms)', m && Math.abs(Number(m[1]) - parseInt(shown)) <= 25, `${m?.[1]} vs ${shown}`);
ok('the reason says you played together', /You have played together: about \d+ ms apart/.test(after));
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

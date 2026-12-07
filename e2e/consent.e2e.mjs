// Run: node e2e/consent.e2e.mjs [baseUrl]
// A musician ticks "Don't record me": the host sees it, is told, and the take leaves them out.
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
const host = await person(), guest = await person(), other = await person();
await host.goto(base + '/rooms/new'); await host.waitForURL(/\/start/);
await host.getByRole('textbox', { name: 'Your name' }).fill('Host'); await host.getByRole('button', { name: 'Continue' }).click(); await host.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await host.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Count', mode: 'live', visibility: 'private', capacity: 4, bpm: 120 } })).json();
await host.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await host.getByRole('button', { name: 'Enter studio' }).click(); await host.waitForSelector('.studio');
await guest.goto(`${base}/i/${inviteCode}`); await guest.waitForURL(/\/r\//); await guest.getByRole('textbox', { name: 'Your name' }).fill('Guest'); await guest.getByRole('button', { name: /Join jam/ }).click(); await guest.waitForSelector('.studio');
await other.goto(`${base}/i/${inviteCode}`); await other.waitForURL(/\/r\//); await other.getByRole('textbox', { name: 'Your name' }).fill('Other'); await other.getByRole('button', { name: /Join jam/ }).click(); await other.waitForSelector('.studio');
await host.waitForFunction(() => document.querySelectorAll('.stage-card').length >= 3, null, { timeout: 20000 });
await guest.getByLabel("Don't record me").check();
const hostSees = await host.locator('.stage-card[data-peer="Guest"]').getByText('Not recorded').waitFor({ timeout: 5000 }).then(() => true, () => false);
ok('host sees "Not recorded" on the guest card', hostSees);
ok('guest sees their own choice on their card', await guest.getByText('You asked not to be recorded').isVisible());
await host.getByRole('button', { name: /Record stems/ }).click();
const banner = await host.getByText(/Guest asked not to be recorded and is left out/).waitFor({ timeout: 3000 }).then(() => true, () => false);
ok('host is told who is left out', banner);
const gBanner = await guest.getByText(/You asked not to be recorded, so you are left out/).waitFor({ timeout: 5000 }).then(() => true, () => false);
ok('guest is told they are left out of the recording', gBanner);
await host.waitForTimeout(1500);
await host.getByRole('button', { name: /Stop recording/ }).click();
const saved = await host.getByText(/Saved \d+ stems/).textContent({ timeout: 10000 }).catch(() => '');
ok('take has 3 stems (host, other, mix), not the guest', /Saved 3 stems/.test(saved), `(${saved})`);
await guest.getByLabel("Don't record me").uncheck();
const cleared = await host.locator('.stage-card[data-peer="Guest"]').getByText('Not recorded').waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
ok('unticking clears it for everyone', cleared);
const remembered = await guest.evaluate(() => JSON.parse(localStorage.getItem('jam.audio.v1') ?? '{}').noRecord);
ok('choice is remembered on the device', remembered === false);
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

// Run: node e2e/toofar.e2e.mjs [baseUrl]
// When a musician stays too far away (test hook pretends 60 ms), the room suggests Interval mode and the
// host can open an Interval room: its invite lands in chat and the guest can follow it.
const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs');
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); };
async function person() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript(() => { localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })); localStorage.setItem('jam.debug.v1', JSON.stringify({ netMs: 60 })); });
  const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('pageerror', e.message)); return page;
}
const host = await person(), guest = await person();
await host.goto(base + '/rooms/new'); await host.waitForURL(/\/start/);
await host.getByRole('textbox', { name: 'Your name' }).fill('Host'); await host.getByRole('button', { name: 'Continue' }).click(); await host.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await host.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Count', mode: 'live', visibility: 'private', capacity: 4, bpm: 120 } })).json();
await host.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await host.getByRole('button', { name: 'Enter studio' }).click(); await host.waitForSelector('.studio');
await guest.goto(`${base}/i/${inviteCode}`); await guest.waitForURL(/\/r\//); await guest.getByRole('textbox', { name: 'Your name' }).fill('Guest'); await guest.getByRole('button', { name: /Join jam/ }).click(); await guest.waitForSelector('.studio');

const banner = (p) => p.getByText(/about 60 ms away on the network/).waitFor({ timeout: 25000 }).then(() => true, () => false);
const [hb, gb] = await Promise.all([banner(host), banner(guest)]);
ok('host is told the guest is too far to play in time', hb);
ok('guest is told too', gb);
ok('only the host gets the button', (await host.getByRole('button', { name: 'Open an Interval room' }).count()) === 1 && (await guest.getByRole('button', { name: 'Open an Interval room' }).count()) === 0);
await host.getByRole('button', { name: 'Open an Interval room' }).click();
await host.waitForURL(/\/r\//, { timeout: 10000 });
const entered = await host.getByRole('button', { name: 'Enter studio' }).click({ timeout: 10000 }).then(() => host.waitForSelector('.studio', { timeout: 10000 })).then(() => true, () => false);
ok('host lands in the new room', entered);
ok('new room is Interval mode', /Interval/.test(await host.locator('#studio-title').textContent()));
await guest.getByRole('button', { name: /Show chat/ }).click();
const line = await guest.getByText(/opened an Interval room: http/).textContent({ timeout: 10000 }).catch(() => '');
ok('the invite link arrives in the old room\'s chat', /\/i\/[\w-]+/.test(line), `(${line})`);
ok('the invite in chat is a clickable link', (await guest.locator('.chat-text a[href*="/i/"]').count()) === 1);
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

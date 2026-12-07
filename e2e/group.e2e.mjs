// End-to-end: a full room from one invite link, with no accounts anywhere.
// The host starts with just a name, 5 more musicians join from the invite link (6 = the P2P mesh cap),
// a listener joins from the listen-only link, a 7th "musician" is seated as a listener automatically,
// and once the room is at capacity the next person gets a clear "full" message.
// Run: node e2e/group.e2e.mjs [baseUrl]
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const results = [];
const ok = (name, cond, extra = '') => { results.push([name, !!cond, extra]); console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); };

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
async function person(label) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${label}] pageerror`, e.message));
  return { ctx, page, label };
}
// Musicians: the stage heading count. Listeners: the audience count (absent when 0).
const SEL = { Musicians: '.stage-head .count', Listeners: '.audience-count' };
const count = (page, title) => page.locator(SEL[title]).first().textContent({ timeout: 2000 }).then(Number, () => 0);
const waitCount = (page, title, n, timeout = 25000) => page.waitForFunction(([t, n]) => {
  const h = document.querySelector(t);
  return h && Number(h.textContent) === n;
}, [SEL[title], n], { timeout }).then(() => true, () => false);
const connectedLinks = (page) => page.evaluate(() => [...document.querySelectorAll('.card-route')].filter((e) => /^Connected/.test(e.textContent)).length);

// 1. Host: no sign-up, just a name.
const host = await person('host');
await host.page.goto(base + '/rooms/new');
await host.page.waitForURL(/\/start/, { timeout: 10000 });
ok('creating a room asks only for a name (no sign-up)', true, host.page.url().replace(base, ''));
await host.page.getByRole('textbox', { name: 'Your name' }).fill('Host');
await host.page.getByRole('button', { name: 'Continue' }).click();
await host.page.waitForURL(/\/rooms\/new/, { timeout: 10000 });
const cr = await host.page.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Group jam', mode: 'live', visibility: 'private', capacity: 8, bpm: 100, timeSig: [4, 4] } });
const { room, inviteCode } = await cr.json();
ok('profile without account can create a room', cr.ok() && room?.id, cr.status());
await host.page.goto(`${base}/r/${room.id}?invite=${inviteCode}`);
await host.page.getByRole('button', { name: 'Enter studio' }).click();
await host.page.waitForSelector('.studio', { timeout: 15000 });

// 2. Five more musicians from the same invite link.
const players = [host];
for (let i = 1; i <= 5; i++) {
  const p = await person('p' + i);
  await p.page.goto(`${base}/i/${inviteCode}`);
  await p.page.waitForURL(/\/r\//, { timeout: 10000 });
  await p.page.getByRole('textbox', { name: 'Your name' }).fill('Player ' + i);
  await p.page.getByRole('button', { name: 'Join jam' }).click();
  await p.page.waitForSelector('.studio', { timeout: 15000 });
  players.push(p);
}
ok('6 musicians in the room (host sees 6)', await waitCount(host.page, 'Musicians', 6), String(await count(host.page, 'Musicians')));
ok('last joiner also sees 6 musicians', await waitCount(players[5].page, 'Musicians', 6));
const meshOk = await host.page.waitForFunction(() => [...document.querySelectorAll('.card-route')].filter((e) => /^Connected/.test(e.textContent)).length >= 5, null, { timeout: 45000 }).then(() => true, () => false);
ok('host has audio links to all 5 other musicians', meshOk, `${await connectedLinks(host.page)} connected`);
const p5links = await players[5].page.waitForFunction(() => [...document.querySelectorAll('.card-route')].filter((e) => /^Connected/.test(e.textContent)).length >= 5, null, { timeout: 30000 }).then(() => true, () => false);
ok('last joiner has audio links to all 5 others (full mesh)', p5links, `${await connectedLinks(players[5].page)} connected`);

// 3. Listener from the listen-only link.
const listener = await person('listener');
await listener.page.goto(`${base}/i/${inviteCode}?listen=1`);
await listener.page.waitForURL(/listen=1/, { timeout: 10000 });
await listener.page.getByRole('textbox', { name: 'Your name' }).fill('Fan');
await listener.page.getByRole('button', { name: 'Listen to the jam' }).click();
await listener.page.waitForSelector('.studio', { timeout: 15000 });
ok('listen-only link joins as a listener', await waitCount(listener.page, 'Listeners', 1));
ok('host sees 1 listener and still 6 musicians', (await waitCount(host.page, 'Listeners', 1)) && (await waitCount(host.page, 'Musicians', 6)), `${await count(host.page, 'Listeners')} / ${await count(host.page, 'Musicians')}`);
const lLinks = await listener.page.waitForFunction(() => [...document.querySelectorAll('.card-route')].filter((e) => /^Connected/.test(e.textContent)).length >= 6, null, { timeout: 45000 }).then(() => true, () => false);
ok('listener receives audio from all 6 musicians', lLinks, `${await connectedLinks(listener.page)} connected`);
const usesMic = await listener.page.evaluate(() => !!document.querySelector('.studio-banner.danger'));
ok('listener page shows no input error (no microphone needed)', !usesMic);

// 4. A 7th person on the normal link is seated as a listener (mesh cap), not rejected.
const extra = await person('extra');
await extra.page.goto(`${base}/i/${inviteCode}`);
await extra.page.waitForURL(/\/r\//, { timeout: 10000 });
await extra.page.getByRole('textbox', { name: 'Your name' }).fill('Late player');
await extra.page.getByRole('button', { name: 'Join jam' }).click();
await extra.page.waitForSelector('.studio', { timeout: 15000 });
ok('7th musician is seated as a listener', await waitCount(extra.page, 'Listeners', 2));

// 4b. Broadcast tree: the first listener mixes, the second hears the band through it, and musicians
// do not open a connection to the second listener (their upload does not grow with the audience).
ok('first listener is the mix node', await listener.page.getByText('mixes the band').waitFor({ timeout: 10000 }).then(() => true, () => false));
ok('second listener hears through the audience relay', await extra.page.getByText('Heard through the audience relay').first().waitFor({ timeout: 10000 }).then(() => true, () => false));
const relayAudio = await extra.page.waitForFunction(async () => {
  const f = document.querySelector('.strip-master .meter-fill');
  return f && Number(getComputedStyle(f).getPropertyValue('--lvl')) > 0.05;
}, null, { timeout: 30000, polling: 100 }).then(() => true, () => false);
ok('second listener receives the mixed stream (master meter moves)', relayAudio);
await host.page.getByRole('button', { name: 'Connection details' }).click();
await host.page.waitForFunction(() => document.querySelectorAll('.path-table tbody tr').length >= 6, null, { timeout: 20000 }).catch(() => {});
await host.page.waitForTimeout(1000);
const hostRows = await host.page.locator('.path-table tbody tr').count();
ok('host has 6 connections (5 musicians + mix node), none to the relayed listener', hostRows === 6, String(hostRows));
await host.page.keyboard.press('Escape');

// 5. Room at capacity (8): the next person gets a clear message.
const late = await person('late');
await late.page.goto(`${base}/i/${inviteCode}`);
await late.page.waitForURL(/\/r\//, { timeout: 10000 });
await late.page.getByRole('textbox', { name: 'Your name' }).fill('Too late');
await late.page.getByRole('button', { name: 'Join jam' }).click();
const full = await late.page.getByText('This room is full').waitFor({ timeout: 20000 }).then(() => true, () => false);
ok('person past room capacity sees "This room is full"', full);

await browser.close();
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);

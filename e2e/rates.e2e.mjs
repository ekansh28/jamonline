// Run: node e2e/rates.e2e.mjs [baseUrl]
// Two musicians at different session sample rates (96 kHz and 44.1 kHz): audio must flow both ways.
const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs');
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
async function person(rate) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript((r) => localStorage.setItem('jam.audio.v1', JSON.stringify({ sampleRate: r, setupDone: true })), rate);
  const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('pageerror', e.message)); return page;
}
const a = await person(96000), b = await person(44100);
await a.goto(base + '/rooms/new'); await a.waitForURL(/\/start/);
await a.getByRole('textbox', { name: 'Your name' }).fill('A96'); await a.getByRole('button', { name: 'Continue' }).click(); await a.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await a.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Rates', mode: 'live', visibility: 'private', capacity: 4 } })).json();
await a.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await a.getByRole('button', { name: 'Enter studio' }).click(); await a.waitForSelector('.studio');
await b.goto(`${base}/i/${inviteCode}`); await b.waitForURL(/\/r\//); await b.getByRole('textbox', { name: 'Your name' }).fill('B44'); await b.getByRole('button', { name: /Join jam/ }).click(); await b.waitForSelector('.studio');
for (const p of [a, b]) await p.waitForFunction(() => [...document.querySelectorAll('.card-route')].some((e) => /^Connected/.test(e.textContent)), null, { timeout: 20000 });
await a.waitForTimeout(3000);
const lvl = (p) => p.evaluate(async () => { let m = 0; for (let i = 0; i < 40; i++) { for (const f of document.querySelectorAll('.strip:not(.strip-self):not(.strip-master) .meter-fill')) m = Math.max(m, Number(getComputedStyle(f).getPropertyValue('--lvl')) || 0); await new Promise((r) => setTimeout(r, 50)); } return m; });
const rate = (p) => p.evaluate(() => document.querySelector('.strip-self') && 1).then(() => p.getByRole('button', { name: 'Connection details' }).click()).then(() => p.locator('.overview-foot').textContent()).then((t) => (p.keyboard.press('Escape'), t));
console.log('A:', await rate(a), '| hears B level', (await lvl(a)).toFixed(2));
console.log('B:', await rate(b), '| hears A level', (await lvl(b)).toFixed(2));
await browser.close();

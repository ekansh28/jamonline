#!/usr/bin/env node
// Echo bot: a headless browser that joins a Jamonline room as a (muted) musician, so everyone in the
// room sees their real measured audio delay to wherever this runs, for example a VPS in New York.
// The bot answers the app's echo probes on the audio connection, so the delay shown on its card in
// the studio is a real round-trip measurement over the internet, not an estimate.
//
// Setup on the VPS (once):
//   mkdir jam-bot && cd jam-bot && npm init -y && npm i playwright && npx playwright install --with-deps chromium
//   copy this file into that folder
// Run:
//   node echo-bot.mjs "https://<your site>/i/<invite code>" [--name "New York bot"] [--minutes 30]
//
// Open the same room in your browser. The bot's card shows your delay to it; the bot prints what it
// measures to each musician every 10 seconds. Press Ctrl+C to stop.
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const invite = args.find((a) => /^https?:\/\//.test(a));
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
if (!invite) { console.error('Usage: node echo-bot.mjs <invite link> [--name "Bot"] [--minutes 30]'); process.exit(1); }
const name = opt('--name', 'Echo bot');
const minutes = Number(opt('--minutes', '30'));

const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('[page error]', e.message));
const stop = async () => { await browser.close().catch(() => {}); process.exit(0); };
process.on('SIGINT', stop);

await page.goto(invite);
await page.waitForURL(/\/r\//, { timeout: 20_000 });
await page.getByRole('textbox', { name: 'Your name' }).fill(name);
await page.getByRole('button', { name: /Join jam|Enter studio/ }).click();
await page.waitForSelector('.studio', { timeout: 20_000 });
// Mute so the fake test tone is not heard; echo probes are answered on their own channel.
await page.getByRole('button', { name: /Mute your instrument/ }).click();
console.log(`${new Date().toISOString()} joined as "${name}" (muted). Watching for ${minutes} min.`);

const until = Date.now() + minutes * 60_000;
while (Date.now() < until) {
  await page.waitForTimeout(10_000);
  const rows = await page.evaluate(() => [...document.querySelectorAll('.stage-card[data-peer]')]
    .filter((c) => !c.querySelector('.you'))
    .map((c) => ({ name: c.dataset.peer, ms: c.dataset.latencyMs, route: c.querySelector('.card-route')?.textContent ?? '' })));
  const line = rows.length ? rows.map((r) => `${r.name}: ${r.ms ? Math.round(Number(r.ms)) + ' ms' : 'measuring'} (${r.route})`).join(' | ') : 'nobody else in the room yet';
  console.log(`${new Date().toISOString().slice(11, 19)}  ${line}`);
}
await stop();

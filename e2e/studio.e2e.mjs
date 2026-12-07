// End-to-end: two musicians (separate browser contexts, fake audio devices) join a Live Jam room on the
// production build served by the Worker (wrangler dev). Verifies signaling, P2P audio link, remote meter activity,
// chat, metronome, local recording and leave. Run: node e2e/studio.e2e.mjs [baseUrl]
import { mkdirSync } from 'node:fs';
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const shots = new URL('../docs/screenshots/', import.meta.url).pathname;
mkdirSync(shots, { recursive: true });
const results = [];
const ok = (name, cond, extra = '') => { results.push([name, !!cond, extra]); console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); };

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const suffix = Date.now().toString(36).slice(-5);
async function user(handle, viewport = { width: 1440, height: 900 }, register = true) {
  const ctx = await browser.newContext({ viewport, permissions: ['microphone'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${handle}] pageerror`, e.message));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[${handle}] console`, m.text()); });
  await page.goto(base + '/');
  if (!register) return { ctx, page };
  const r = await page.request.post(base + '/api/auth/register', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { handle, displayName: handle[0].toUpperCase() + handle.slice(1, -6), password: 'correct horse battery' } });
  ok(`register ${handle}`, r.ok(), r.status());
  return { ctx, page };
}

const a = await user('alice_' + suffix);
const b = await user('bob_' + suffix, undefined, false); // guest: no account
const cr = await a.page.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'E2E Live Jam', mode: 'live', visibility: 'private', capacity: 4, bpm: 96, timeSig: [4, 4] } });
const { room, inviteCode } = await cr.json();
ok('create room', cr.ok() && room?.id, room?.id);

const t0 = Date.now();
await a.page.goto(`${base}/r/${room.id}?invite=${inviteCode}`);
await a.page.getByRole('button', { name: 'Enter studio' }).click();
await a.page.waitForSelector('.studio', { timeout: 15000 });
const tInv = Date.now();
await b.page.goto(`${base}/i/${inviteCode}`);
await b.page.waitForURL(/\/r\//, { timeout: 10000 });
await b.page.getByRole('textbox', { name: 'Your name' }).fill('Bob');
await b.page.screenshot({ path: shots + 'invite-guest-lobby.png' });
const tClick = Date.now();
await b.page.getByRole('button', { name: 'Join jam' }).click();
await b.page.waitForSelector('.studio', { timeout: 15000 });
ok('guest joins from invite link with one click (no account)', true, `click→studio ${Date.now() - tClick} ms, link→studio ${Date.now() - tInv} ms`);

// Wait for a connected link with stats
const linked = await a.page.waitForFunction(() => [...document.querySelectorAll('.card-route')].some((e) => /^Connected/.test(e.textContent)), null, { timeout: 20000 }).then(() => true, () => false);
ok('peer link connected (A sees B)', linked);
const route = await a.page.locator('.card-route').filter({ hasText: /^Connected/ }).first().textContent().catch(() => '');
ok('route reported', /directly|relay/.test(route), route);
const isolated = await a.page.evaluate(() => crossOriginIsolated);
ok('cross-origin isolated', isolated);

// Remote meter activity: the fake mic emits a periodic beep; B's strip on A should move.
await a.page.waitForTimeout(3000);
const levels = await a.page.evaluate(async () => {
  const fills = [...document.querySelectorAll('.strip:not(.strip-self):not(.strip-master) .meter-fill')];
  let max = 0;
  for (let i = 0; i < 40; i++) { for (const f of fills) max = Math.max(max, Number(getComputedStyle(f).getPropertyValue('--lvl')) || 0); await new Promise((r) => setTimeout(r, 50)); }
  return max;
});
ok('remote audio reaches A mixer', levels > 0.05, `meter pos max ${levels.toFixed(2)}`);
const lat = await a.page.locator('.strip-lat').first().textContent();
ok('per-channel latency shown', /\d+ ms/.test(lat ?? ''), lat);
console.log('A path row:', await a.page.locator('.stage-card').nth(1).textContent());
// Connection details dialog shows the full numbers
await a.page.getByRole('button', { name: 'Connection details' }).click();
const detailRow = await a.page.locator('.path-table tbody tr').first().textContent({ timeout: 5000 }).catch(() => '');
ok('connection details dialog lists the path', /Direct|Relayed/.test(detailRow), detailRow);
console.log('A device:', await a.page.locator('.overview-foot').textContent());
await a.page.keyboard.press('Escape');

// Chat
await b.page.keyboard.press('c').catch(() => {});
const chatInput = b.page.getByRole('textbox', { name: 'Message' });
if (!(await chatInput.isVisible().catch(() => false))) await b.page.getByRole('button', { name: /Show chat/ }).click();
await b.page.getByRole('textbox', { name: 'Message' }).fill('hello from bob');
await b.page.keyboard.press('Enter');
const gotChat = await a.page.waitForFunction(() => document.body.textContent.includes('hello from bob'), null, { timeout: 5000 }).then(() => true, () => false);
ok('chat delivered', gotChat);

// Metronome (host = A)
await a.page.getByRole('button', { name: /Start shared metronome/ }).click();
const metroB = await b.page.waitForFunction(() => document.querySelector('.beat.on') !== null, null, { timeout: 6000 }).then(() => true, () => false);
ok('metronome running on B (beat lights)', metroB);
// BPM change by host propagates
await a.page.locator('.tempo-input').fill('120');
await a.page.keyboard.press('Enter');
const bpmB = await b.page.waitForFunction(() => document.querySelector('.tempo-input')?.value === '120', null, { timeout: 5000 }).then(() => true, () => false);
ok('BPM change propagates', bpmB);
// Non-host cannot edit tempo
ok('guest tempo is read-only', (await b.page.locator('.tempo-input').getAttribute('readonly')) !== null);

// Recording on A, consent notice on B
await a.page.getByRole('button', { name: /Record stems/ }).click();
const notice = await b.page.waitForFunction(() => /is recording this session/.test(document.body.textContent), null, { timeout: 5000 }).then(() => true, () => false);
ok('recording notice shown to others', notice);
await a.page.waitForTimeout(2000);
await a.page.getByRole('button', { name: /Stop recording/ }).click();
await a.page.waitForSelector('text=/Saved \\d+ stems/', { timeout: 10000 }).catch(() => {});
const take = await a.page.evaluate(async () => {
  const db = await new Promise((res) => { const r = indexedDB.open('jam-recordings'); r.onsuccess = () => res(r.result.objectStoreNames.contains('takes') ? r.result : (r.result.close(), null)); r.onerror = () => res(null); });
  if (!db) return null;
  const all = await new Promise((res) => { const tx = db.transaction('takes'); const q = tx.objectStore('takes').getAll(); q.onsuccess = () => res(q.result); });
  db.close();
  return all.length ? { n: all[0].tracks.length, dur: all[0].durationSec, names: all[0].tracks.map((t) => t.name), bytes: all[0].tracks.map((t) => t.blob.size) } : null;
});
if (!take) console.log('DBs:', await a.page.evaluate(async () => JSON.stringify(await indexedDB.databases())), 'toasts:', await a.page.locator('.toast, [role=status]').allTextContents());
ok('take saved with stems', take && take.n >= 3 && take.dur > 1.5, JSON.stringify(take));

await a.page.screenshot({ path: shots + 'studio-live-1440.png' });
await b.page.setViewportSize({ width: 834, height: 1112 });
await b.page.waitForTimeout(400);
await b.page.screenshot({ path: shots + 'studio-live-834.png' });
await b.page.setViewportSize({ width: 390, height: 844 });
await b.page.waitForTimeout(400);
await b.page.screenshot({ path: shots + 'studio-live-390.png', fullPage: true });

// Moderation: host removes B
await a.page.getByRole('button', { name: /^Options for / }).first().click();
await a.page.getByRole('menuitem', { name: 'Remove from room' }).click();
const kicked = await b.page.waitForFunction(() => /removed from this room/.test(document.body.textContent), null, { timeout: 6000 }).then(() => true, () => false);
ok('kick ends guest session with message', kicked);
const gone = await a.page.waitForFunction(() => document.querySelectorAll('.stage-card').length === 1, null, { timeout: 6000 }).then(() => true, () => false);
ok('host view drops kicked peer', gone);

// Leave releases audio
await a.page.getByRole('button', { name: 'Leave' }).click();
await a.page.waitForURL(/\/home/, { timeout: 5000 });
ok('leave returns to dashboard', true);

await browser.close();
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);

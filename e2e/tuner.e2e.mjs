// Run: node e2e/tuner.e2e.mjs [baseUrl]
// The tuner reads a fake microphone playing a steady 110 Hz (A2) and shows A2, in tune.
import { writeFileSync } from 'node:fs';
const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs');
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); };

// 10 s of 110 Hz with two harmonics, 48 kHz mono 16-bit.
const sr = 48000, n = sr * 10, wav = Buffer.alloc(44 + n * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) { const t = (2 * Math.PI * 110 * i) / sr; wav.writeInt16LE(Math.round(9000 * (Math.sin(t) + 0.5 * Math.sin(2 * t) + 0.25 * Math.sin(3 * t))), 44 + i * 2); }
writeFileSync('/tmp/a2.wav', wav);

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=/tmp/a2.wav', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
await ctx.addInitScript(() => localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })));
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(base + '/rooms/new'); await page.waitForURL(/\/start/);
await page.getByRole('textbox', { name: 'Your name' }).fill('Tuner test'); await page.getByRole('button', { name: 'Continue' }).click(); await page.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await page.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Tuner', mode: 'live', visibility: 'private', capacity: 2 } })).json();
await page.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await page.getByRole('button', { name: 'Enter studio' }).click(); await page.waitForSelector('.studio');

await page.getByRole('button', { name: 'Tuner (T)' }).click();
ok('tuner dialog opens', await page.getByRole('dialog', { name: 'Tuner' }).waitFor({ timeout: 3000 }).then(() => true, () => false));
const got = await page.waitForFunction(() => { const t = document.querySelector('.tuner-note')?.textContent ?? ''; return t.startsWith('A') ? t : null; }, null, { timeout: 8000 }).then((h) => h.jsonValue(), () => null);
ok('shows A2 for a 110 Hz input', got === 'A2', `(${got})`);
const read = await page.locator('.tuner-read').textContent();
const hz = Number(/([\d.]+) Hz/.exec(read ?? '')?.[1]);
ok('frequency reads 110 Hz within 1 Hz', Math.abs(hz - 110) < 1, `(${read})`);
const spoken = await page.waitForFunction(() => document.querySelector('.tuner [role=status]')?.textContent || null, null, { timeout: 4000 }).then((h) => h.jsonValue(), () => '');
ok('status text for screen readers', /^A2, (in tune|\d+ cents (flat|sharp))$/.test(spoken), `(${spoken})`);
await page.keyboard.press('Escape');
ok('tuner closes with Escape', !(await page.getByRole('dialog', { name: 'Tuner' }).isVisible()));
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

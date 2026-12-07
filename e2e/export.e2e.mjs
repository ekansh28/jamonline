// Stem export: record a short take, then download it as WAV, FLAC and Opus from the Recordings page.
// Each file is checked with ffprobe (format, length) and FLAC is decoded and compared with the WAV.
// Run: node e2e/export.e2e.mjs [baseUrl]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${n} ${x}`); };
const dir = mkdtempSync(join(tmpdir(), 'jam-e2e-export-'));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'], acceptDownloads: true });
await ctx.addInitScript(() => localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })));
const p = await ctx.newPage(); p.on('pageerror', (e) => console.log('pageerror', e.message));
await p.goto(base + '/rooms/new'); await p.waitForURL(/\/start/);
await p.getByRole('textbox', { name: 'Your name' }).fill('Rec'); await p.getByRole('button', { name: 'Continue' }).click(); await p.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await p.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Export test', mode: 'studio', visibility: 'private', capacity: 4, bpm: 100 } })).json();
await p.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await p.getByRole('button', { name: 'Enter studio' }).click(); await p.waitForSelector('.studio');
await p.waitForTimeout(1500);
await p.getByRole('button', { name: /Record stems/ }).click();
await p.waitForTimeout(6000);
await p.getByRole('button', { name: /Stop recording/ }).click();
await p.getByText(/Saved \d+ stems/).waitFor({ timeout: 10000 });
await p.getByRole('button', { name: /Leave/ }).first().click();
await p.goto(base + '/recordings');
await p.locator('.track').first().waitFor();
const probe = (f) => JSON.parse(String(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels,sample_rate:format=duration', '-of', 'json', f]).stdout || '{}'));
const files = {};
for (const fmt of ['WAV', 'FLAC', 'Opus']) {
  await p.getByRole('tab', { name: fmt }).or(p.getByRole('radio', { name: fmt })).first().click();
  const t0 = Date.now();
  const dl = p.waitForEvent('download', { timeout: 60000 });
  await p.getByRole('button', { name: new RegExp(`Download .* stem as ${fmt}`) }).first().click();
  const d = await dl;
  const f = join(dir, d.suggestedFilename());
  await d.saveAs(f);
  const info = probe(f);
  files[fmt] = { f, size: statSync(f).size, ms: Date.now() - t0, info };
  console.log(fmt, d.suggestedFilename(), files[fmt].size, 'bytes,', files[fmt].ms, 'ms', JSON.stringify(info));
}
const dur = (k) => Number(files[k].info.format?.duration ?? 0);
ok('FLAC file is FLAC, same length as the WAV', files.FLAC.info.streams?.[0]?.codec_name === 'flac' && Math.abs(dur('FLAC') - dur('WAV')) < 0.01, `${dur('FLAC')} s vs ${dur('WAV')} s`);
ok('Opus file is Opus, same length within 30 ms', files.Opus.info.streams?.[0]?.codec_name === 'opus' && Math.abs(dur('Opus') - dur('WAV')) < 0.03, `${dur('Opus')} s`);
const same = spawnSync('bash', ['-c', `cmp <(ffmpeg -v error -i '${files.WAV.f}' -f s32le -) <(ffmpeg -v error -i '${files.FLAC.f}' -f s32le -)`]).status === 0;
ok('FLAC decodes to exactly the WAV samples', same);
ok('FLAC is smaller than WAV', files.FLAC.size < files.WAV.size * 0.7, `${Math.round(100 * files.FLAC.size / files.WAV.size)}% of WAV`);
ok('Opus is much smaller than WAV', files.Opus.size < files.WAV.size * 0.15, `${Math.round(100 * files.Opus.size / files.WAV.size)}% of WAV`);
ok('file names carry the right extension', /\.flac$/.test(files.FLAC.f) && /\.opus$/.test(files.Opus.f));
await p.locator('article.panel').first().screenshot({ path: '/tmp/mix/export-ui.png' });
console.log(`\n${pass}/${pass + fail} checks passed`);
await browser.close();
process.exit(fail ? 1 : 0);

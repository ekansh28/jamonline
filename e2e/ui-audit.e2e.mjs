// UI audit across the main pages at phone, tablet and desktop widths. For each page it reports:
// horizontal overflow, controls without an accessible name, tap targets under 24x24 px (WCAG 2.2 AA),
// and text under 12 px. Run: node e2e/ui-audit.e2e.mjs [baseUrl] [--strict]
const PW = process.env.PLAYWRIGHT_PATH ?? '/opt/node22/lib/node_modules/playwright/index.mjs';
const { chromium } = await import(PW);
const base = process.argv[2]?.startsWith('http') ? process.argv[2] : 'http://127.0.0.1:8787';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const widths = [390, 834, 1440];
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
await ctx.addInitScript(() => localStorage.setItem('jam.audio.v1', JSON.stringify({ setupDone: true })));
const page = await ctx.newPage();
await page.goto(base + '/rooms/new'); await page.waitForURL(/\/start/);
await page.getByRole('textbox', { name: 'Your name' }).fill('Audit'); await page.getByRole('button', { name: 'Continue' }).click(); await page.waitForURL(/\/rooms\/new/);
const { room, inviteCode } = await (await page.request.post(base + '/api/rooms', { headers: { 'x-jo': '1', 'content-type': 'application/json' }, data: { name: 'Audit room', mode: 'live', visibility: 'public', capacity: 4, bpm: 100 } })).json();

const audit = () => page.evaluate(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('[aria-hidden="true"], .sr-only'); };
  const name = (e) => (e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby'))?.textContent || e.textContent || e.getAttribute('title') || (e.labels?.[0]?.textContent) || e.getAttribute('placeholder') || '').trim();
  const ctl = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=slider], [role=button], [role=tab], [role=switch], [role=menuitem]')].filter(vis);
  const unnamed = ctl.filter((e) => !name(e)).map((e) => e.outerHTML.slice(0, 90));
  const small = ctl.filter((e) => { const r = e.getBoundingClientRect(); const lr = e.labels?.[0]?.getBoundingClientRect(); if (lr && lr.width >= 24 && lr.height >= 24) return false; /* the label is the target */ return (r.width < 24 || r.height < 24) && !(e.tagName === 'A' && getComputedStyle(e).display === 'inline'); })
    .map((e) => { const r = e.getBoundingClientRect(); return `${name(e).slice(0, 24) || e.tagName} ${Math.round(r.width)}x${Math.round(r.height)}`; });
  const tiny = new Set();
  for (const e of document.querySelectorAll('body *')) {
    if (!vis(e) || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const fs = parseFloat(getComputedStyle(e).fontSize); if (fs < 12) tiny.add(`${e.textContent.trim().slice(0, 16)} ${fs}px`);
  }
  return { overflow: document.documentElement.scrollWidth - innerWidth, unnamed, small, tiny: [...tiny].slice(0, 12), tinyCount: tiny.size };
});

const pages = [['landing', '/'], ['dashboard', '/dashboard'], ['rooms', '/rooms'], ['create room', '/rooms/new'], ['settings', '/settings'], ['lobby', `/r/${room.id}?invite=${inviteCode}`], ['studio', null]];
const report = {};
for (const w of widths) {
  await page.setViewportSize({ width: w, height: w < 500 ? 844 : 900 });
  for (const [label, path] of pages) {
    if (path) { await page.goto(base + path); await page.waitForTimeout(600); }
    else { await page.goto(`${base}/r/${room.id}?invite=${inviteCode}`); await page.getByRole('button', { name: 'Enter studio' }).click(); await page.waitForSelector('.studio'); await page.waitForTimeout(1200); }
    const r = await audit();
    report[`${label} @${w}`] = r;
    console.log(`${label} @${w}: overflow ${r.overflow}px, unnamed ${r.unnamed.length}, small targets ${r.small.length}, text<12px ${r.tinyCount}`);
    if (r.unnamed.length) console.log('   unnamed:', r.unnamed.slice(0, 4).join(' || '));
    if (r.small.length) console.log('   small:', r.small.slice(0, 8).join(', '));
    if (r.tinyCount) console.log('   tiny:', r.tiny.slice(0, 6).join(', '));
    await page.screenshot({ path: `/tmp/mix/audit-${label.replace(' ', '-')}-${w}.png` });
    if (!path) { await page.getByRole('button', { name: /Leave/ }).first().click().catch(() => {}); await page.waitForTimeout(500); }
  }
}
const totals = Object.values(report).reduce((t, r) => ({ overflow: t.overflow + (r.overflow > 0 ? 1 : 0), unnamed: t.unnamed + r.unnamed.length, small: t.small + r.small.length, tiny: t.tiny + r.tinyCount }), { overflow: 0, unnamed: 0, small: 0, tiny: 0 });
console.log('\nTOTALS', JSON.stringify(totals));
await browser.close();
if (process.argv.includes('--strict')) process.exit(totals.overflow || totals.unnamed ? 1 : 0);

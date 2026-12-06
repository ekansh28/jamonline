import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { start, type TestServer } from './helpers.ts';

let s: TestServer;
let dir: string;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jo-dist-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>jam</title>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  // the real header rules the SPA ships with
  copyFileSync(resolve(import.meta.dirname, '../../web/public/_headers'), join(dir, '_headers'));
  writeFileSync(join(dir, '..', 'jo-secret.txt'), 'nope');
  s = await start({ assets: dir });
});
after(async () => {
  await s.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(join(dir, '..', 'jo-secret.txt'), { force: true });
});

test('serves SPA with fallback, isolation headers, immutable assets, no traversal', async () => {
  const idx = await fetch(s.base + '/');
  assert.equal(idx.status, 200);
  assert.match(idx.headers.get('content-type')!, /text\/html/);
  assert.equal(idx.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(idx.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.match(idx.headers.get('content-security-policy')!, /default-src 'self'/);
  assert.equal(idx.headers.get('x-frame-options'), 'DENY');

  // client routes: browser navigations and plain fetches both get the SPA shell
  for (const headers of [{ 'sec-fetch-mode': 'navigate' }, {}] as Record<string, string>[]) {
    const deep = await fetch(s.base + '/rooms/abc', { headers });
    assert.equal(deep.status, 200);
    assert.match(await deep.text(), /<title>jam/);
    assert.equal(deep.headers.get('cross-origin-embedder-policy'), 'require-corp');
  }

  const asset = await fetch(s.base + '/assets/app-abc123.js');
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control')!, /immutable/);
  assert.match(asset.headers.get('content-type')!, /javascript/);
  assert.equal(asset.headers.get('cross-origin-resource-policy'), 'same-origin');

  // Missing files are never served as something else. (Cloudflare's SPA mode answers unknown paths
  // that do not reach the Worker with index.html; the Node server answered 404.)
  const missing = await fetch(s.base + '/assets/missing.js');
  assert.ok(missing.status === 404 || /text\/html/.test(missing.headers.get('content-type')!));
  for (const p of ['/..%2fjo-secret.txt', '/%2e%2e/jo-secret.txt']) {
    const r = await fetch(s.base + p);
    assert.ok(!(await r.text()).includes('nope'), p);
  }
  assert.equal((await fetch(s.base + '/api/unknown')).status, 404);
});

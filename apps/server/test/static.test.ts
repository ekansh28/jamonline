import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start, type TestServer } from './helpers.ts';

let s: TestServer;
let dir: string;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jo-dist-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>jam</title>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, '..', 'jo-secret.txt'), 'nope');
  s = await start({ production: true, webDist: dir });
});
after(async () => {
  await s.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(join(dir, '..', 'jo-secret.txt'), { force: true });
});

test('serves SPA with fallback, immutable assets, no traversal', async () => {
  const idx = await fetch(s.base + '/');
  assert.equal(idx.status, 200);
  assert.match(idx.headers.get('content-type')!, /text\/html/);
  assert.equal(idx.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.ok(idx.headers.get('content-security-policy'));

  const deep = await fetch(s.base + '/rooms/abc');
  assert.equal(deep.status, 200);
  assert.match(await deep.text(), /<title>jam/);

  const asset = await fetch(s.base + '/assets/app-abc123.js');
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control')!, /immutable/);
  assert.match(asset.headers.get('content-type')!, /javascript/);

  assert.equal((await fetch(s.base + '/assets/missing.js')).status, 404);
  assert.equal((await fetch(s.base + '/..%2fjo-secret.txt')).status, 404);
  assert.equal((await fetch(s.base + '/%2e%2e/jo-secret.txt')).status, 404);
  assert.equal((await fetch(s.base + '/api/unknown')).status, 404);
});

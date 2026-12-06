// CI helper: make apps/worker/wrangler.jsonc deployable without hand edits.
// - finds or creates the D1 database "jamonline" and writes its id
// - sets PBKDF2_ITERATIONS from env (Workers Free plan: 10 ms CPU per request ⇒ keep ≈10000)
// Needs CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID in the environment.
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const cfg = 'apps/worker/wrangler.jsonc';
const sh = (c) => execSync(c, { cwd: 'apps/worker', encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const list = JSON.parse(sh('npx wrangler d1 list --json'));
let db = list.find((d) => d.name === 'jamonline');
if (!db) {
  sh('npx wrangler d1 create jamonline');
  db = JSON.parse(sh('npx wrangler d1 list --json')).find((d) => d.name === 'jamonline');
}
if (!db?.uuid) throw new Error('Could not find or create D1 database "jamonline"');
let text = readFileSync(cfg, 'utf8');
text = text.replace(/"database_id":\s*"[^"]*"/, `"database_id": "${db.uuid}"`);
const iters = process.env.PBKDF2_ITERATIONS || '10000';
text = text.replace(/"PBKDF2_ITERATIONS":\s*"[^"]*"/, `"PBKDF2_ITERATIONS": "${iters}"`);
writeFileSync(cfg, text);
console.log(`D1 jamonline = ${db.uuid}; PBKDF2_ITERATIONS = ${iters}`);

// Wrangler custom build step (see wrangler.jsonc "build"): makes sure dependencies are installed and
// builds the SPA into apps/web/dist. Works in Cloudflare Workers Builds with its default settings.
// Set JO_SKIP_WEB_BUILD=1 to skip (the worker test harness does, and serves a prebuilt dist).
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (process.env.JO_SKIP_WEB_BUILD === '1') process.exit(0);
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
if (!existsSync('node_modules/vite') || !existsSync('node_modules/preact')) run('npm ci --no-audit --no-fund');
run('npm run build -w apps/web');

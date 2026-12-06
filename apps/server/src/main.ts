import { createServer } from './server.ts';

const jam = createServer();
const { config, server } = jam;

if (config.production && !process.env.SECRET) {
  process.stdout.write(JSON.stringify({ level: 'warn', msg: 'SECRET not set; using a random per-boot ticket key' }) + '\n');
}

server.listen(config.port, config.host, () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : config.port;
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), msg: 'listening', port, production: config.production }) + '\n');
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  process.stdout.write(JSON.stringify({ msg: 'shutdown', signal }) + '\n');
  const force = setTimeout(() => process.exit(1), 5000);
  force.unref();
  await jam.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

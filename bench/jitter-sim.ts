// Deterministic simulation of the receive buffer (JitterController) under network patterns, for comparing
// versions without the noise of real browsers. Run: node bench/jitter-sim.ts [path/to/jitter.ts]
// Reports per scenario: dropouts per minute, average and 95th percentile buffer (ms) after the first 5 s.
const path = process.argv[2] ?? new URL('../apps/web/src/audio/jitter.ts', import.meta.url).pathname;
const { JitterController, defaultJitterConfig } = await import(path);

const SR = 48000, Q = 128, SECONDS = 180;
let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

type Net = (tMs: number) => number; // extra delay (ms) for a packet sent at tMs
const scenarios: [string, number, Net][] = [
  ['wired, 5 ms packets', 240, () => Math.abs(gauss()) * 0.7],
  ['good Wi-Fi, 5 ms packets', 240, () => Math.abs(gauss()) * 2.5 + (rnd() < 0.01 ? 8 * rnd() : 0)],
  ['busy Wi-Fi (stall every ~3 s), 5 ms', 240, (t) => Math.abs(gauss()) * 3 + ((t % 3000) < 25 ? 25 - (t % 3000) : 0)],
  ['wired, 10 ms packets', 480, () => Math.abs(gauss()) * 0.7],
  ['good Wi-Fi, 2.5 ms packets', 120, () => Math.abs(gauss()) * 2.5 + (rnd() < 0.01 ? 8 * rnd() : 0)],
];

for (const [name, p, net] of scenarios) {
  seed = 7;
  const jc = new JitterController(defaultJitterConfig(SR, p), Q);
  const arrivals: number[] = [];
  for (let t = 0; t < SECONDS * 1000; t += (p / SR) * 1000) arrivals.push(t + net(t));
  arrivals.sort((a, b) => a - b); // late packets arrive after newer ones; the reorder buffer plays them in order
  let level = 0, ai = 0, underruns = 0;
  const levels: number[] = [];
  const blockMs = (Q / SR) * 1000;
  for (let t = 0; t < SECONDS * 1000; t += blockMs) {
    while (ai < arrivals.length && arrivals[ai] <= t) { level += p; ai++; }
    const a = jc.update(level);
    if (a.drop) level -= a.drop;
    if (!a.primed) continue;
    const need = Q * a.ratio;
    if (level < need) { underruns++; jc.onUnderrun(); level = 0; continue; }
    level -= need;
    if (t > 5000) levels.push((level / SR) * 1000);
  }
  levels.sort((a, b) => a - b);
  const avg = levels.reduce((a, b) => a + b, 0) / levels.length;
  const p95 = levels[Math.floor(levels.length * 0.95)];
  console.log(`${name.padEnd(38)} dropouts/min ${(underruns / (SECONDS / 60)).toFixed(1).padStart(5)}  buffer avg ${avg.toFixed(1).padStart(5)} ms  p95 ${p95.toFixed(1).padStart(5)} ms`);
}

import { Fragment } from 'preact';
import { me } from '../session.ts';
import { AppShell } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Icon, type IconName } from '../ui/icons.tsx';
import { LatencyBadge, LATENCY_GRADES } from '../ui/badge.tsx';
import { MODE_INFO } from '../ui/format.ts';
import { useTitle } from '../ui/use-async.ts';

// Illustrative one-way latency budget. Labelled as an example in the UI; real values are measured per player.
const BUDGET = [
  { what: 'Audio input', detail: '128-sample buffer at 48 kHz', ms: 3, c: '#8fa2ff' },
  { what: 'Encode', detail: 'Opus, 2.5-5 ms frames', ms: 4, c: '#a6b4ff' },
  { what: 'Network', detail: '~500 km of fibre plus routing', ms: 6, c: '#6fd6a3' },
  { what: 'Jitter buffer', detail: 'adapts to your connection', ms: 5, c: '#e6c36e' },
  { what: 'Audio output', detail: 'to your headphones', ms: 3, c: '#c9a6ff' },
];
const TOTAL = BUDGET.reduce((a, b) => a + b.ms, 0);

const HOW: { icon: IconName; title: string; body: string }[] = [
  { icon: 'network', title: 'Direct between players', body: 'Audio goes peer-to-peer whenever your networks allow it. When a relay is needed, the app tells you, because relays add distance.' },
  { icon: 'waveform', title: 'Small packets, no waiting', body: 'Audio is sent in 2.5-10 ms Opus frames over a channel that never retransmits. A late packet is concealed, not waited for.' },
  { icon: 'sliders', title: 'Processing off the main thread', body: 'Capture, mixing, metering and playback run in an AudioWorklet, so a busy page or chat message cannot cause a dropout.' },
  { icon: 'signal', title: 'Measured, not promised', body: 'Every connection shows its own one-way latency, jitter and packet loss, with a plain-language grade for how it will feel to play.' },
];

const MODES: { id: keyof typeof MODE_INFO; icon: IconName; distance: string; hear: string; record: string }[] = [
  { id: 'live', icon: 'users', distance: 'Same country or neighbouring region', hear: 'Everyone, as it happens', record: 'Not included' },
  { id: 'studio', icon: 'record', distance: 'Same as Live Jam', hear: 'Everyone, as it happens', record: 'Each player as a separate WAV stem, saved on your device' },
  { id: 'interval', icon: 'clock', distance: 'Anywhere', hear: 'Others, one loop behind, in time', record: 'Not included' },
];

const NEEDS: { title: string; body: string }[] = [
  { title: 'An audio interface or USB microphone', body: 'Built-in laptop mics work for trying it out, but add latency and pick up the room.' },
  { title: 'Wired headphones', body: 'Bluetooth adds 100-200 ms on its own, which makes real-time playing impossible. Speakers cause echo.' },
  { title: 'A wired internet connection', body: 'Ethernet is far steadier than Wi-Fi. Upload speed matters less than consistency: about 1 Mbps per player is enough.' },
  { title: 'A current desktop browser', body: 'Chrome, Edge or Firefox on macOS, Windows or Linux. Close other apps that use your audio device.' },
];

export default function Landing(_: { params: Record<string, string> }) {
  useTitle('Play together, live');
  const signedIn = !!me.value;
  return (
    <AppShell>
      <div class="landing">
        <section class="hero" aria-labelledby="hero-title">
          <div class="stack gap-6">
            <p class="caps">Online rehearsal room for musicians</p>
            <h1 id="hero-title">Play together in real time, from different rooms.</h1>
            <p class="hero-lede">
              Plug your instrument into your audio interface, open a room in the browser and play with other musicians,
              with the delay between you measured and shown, not hidden. No downloads, no plug-ins.
            </p>
            <div class="cluster gap-3">
              {signedIn ? (
                <>
                  <Button variant="primary" size="lg" href="/home" iconEnd="arrow-right">Go to your dashboard</Button>
                  <Button size="lg" href="/rooms">Browse rooms</Button>
                </>
              ) : (
                <>
                  <Button variant="primary" size="lg" href="/start?next=%2Frooms%2Fnew" iconEnd="arrow-right">Start a jam</Button>
                  <Button size="lg" href="/rooms">Browse rooms</Button>
                </>
              )}
            </div>
            <p class="hero-note">Real-time playing works best between players a few hundred kilometres apart. For longer distances, use Interval Jam.</p>
          </div>

          <figure class="panel budget" aria-labelledby="budget-cap">
            <div class="spread">
              <p class="caps" id="budget-cap">Where the milliseconds go</p>
              <span class="badge badge-outline">Example</span>
            </div>
            <div class="budget-bar" aria-hidden="true">
              {BUDGET.map((b) => (
                <span key={b.what} class="budget-seg" style={{ '--seg': b.c, flex: b.ms }}>{b.ms}</span>
              ))}
            </div>
            <div class="budget-legend">
              {BUDGET.map((b) => (
                <Fragment key={b.what}>
                  <span class="sw" style={{ '--seg': b.c }} aria-hidden="true" />
                  <span class="what"><b>{b.what}</b> · {b.detail}</span>
                  <span class="ms">{b.ms} ms</span>
                </Fragment>
              ))}
            </div>
            <div class="budget-total">
              <span class="text-sm muted">One way, player to player</span>
              <LatencyBadge ms={TOTAL} label="Example total" />
            </div>
            <figcaption class="text-xs subtle">
              Illustrative budget for two players about 500 km apart on wired connections. Your numbers depend on your
              hardware and route; the app measures them for every connection.
            </figcaption>
          </figure>
        </section>

        <section class="l-section" aria-labelledby="how-title">
          <header>
            <h2 id="how-title">How it keeps latency low</h2>
            <p>
              Sound in air travels about a metre every 3 ms, so two players 7 m apart on a stage already hear each other
              20 ms late. Jamonline aims to keep the network inside that kind of budget.
            </p>
          </header>
          <div class="feature-grid">
            {HOW.map((h) => (
              <div class="feature" key={h.title}>
                <h3><Icon name={h.icon} size={18} />{h.title}</h3>
                <p>{h.body}</p>
              </div>
            ))}
          </div>
          <div class="stack gap-3">
            <p class="text-sm muted">How latency grades read in the app (one-way, mouth to ear):</p>
            <div class="grade-scale">
              {LATENCY_GRADES.map((g, i) => (
                <span key={g.grade} class="row gap-2 text-sm">
                  <LatencyBadge ms={[15, 28, 42, 70][i]} label="Example" />
                  <span class="subtle">{i === 0 ? 'up to 20 ms' : i === 3 ? 'over 50 ms' : `${LATENCY_GRADES[i - 1].max}-${g.max} ms`}</span>
                </span>
              ))}
            </div>
            <p class="text-sm subtle">
              Distance sets a floor no software can beat: light in fibre covers roughly 200 km per millisecond, and real
              routes are longer than a straight line.
            </p>
          </div>
        </section>

        <section class="l-section" aria-labelledby="modes-title">
          <header>
            <h2 id="modes-title">Three ways to play</h2>
            <p>Choose a mode when you open a room. You can see each room's mode before you join.</p>
          </header>
          <div class="mode-cards">
            {MODES.map((m) => (
              <article class="panel mode-card" key={m.id}>
                <h3><Icon name={m.icon} size={18} />{MODE_INFO[m.id].label}</h3>
                <p>{MODE_INFO[m.id].summary}</p>
                {m.id === 'interval' && (
                  <p>
                    It works like passing a loop around: everyone plays along with what the others played during the
                    previous few bars. Great for long distances, but you can't react to each other instantly.
                  </p>
                )}
                <dl class="kv">
                  <dt>Distance</dt><dd>{m.distance}</dd>
                  <dt>You hear</dt><dd>{m.hear}</dd>
                  <dt>Recording</dt><dd>{m.record}</dd>
                </dl>
              </article>
            ))}
          </div>
        </section>

        <section class="l-section" aria-labelledby="needs-title">
          <header>
            <h2 id="needs-title">What you need</h2>
            <p>The setup wizard checks each of these and tells you what's limiting your latency.</p>
          </header>
          <ul class="plain checklist">
            {NEEDS.map((n) => (
              <li key={n.title}>
                <Icon name="check" size={18} />
                <div><strong>{n.title}</strong><span>{n.body}</span></div>
              </li>
            ))}
          </ul>
        </section>

        <section class="panel cta-band" aria-labelledby="cta-title">
          <div class="stack gap-2">
            <h2 id="cta-title">Ready to check your setup?</h2>
            <p class="muted">Type your name (no sign-up), run the audio setup, then open a room and send the invite link to your bandmates.</p>
          </div>
          <div class="cluster">
            {signedIn
              ? <Button variant="primary" size="lg" href="/setup" icon="sliders">Run audio setup</Button>
              : <Button variant="primary" size="lg" href="/start?next=%2Fsetup" iconEnd="arrow-right">Check my setup</Button>}
          </div>
        </section>
      </div>
      <footer class="site-footer">
        <div class="spread">
          <span>Jamonline</span>
          <span class="cluster gap-4"><a href="/rooms">Rooms</a><a href="/recordings">Recordings</a><a href="/login">Log in</a></span>
        </div>
      </footer>
    </AppShell>
  );
}

// Network and audio diagnostics (/diagnostics): browser capabilities, device timing, processing load,
// hardware loopback latency and network reachability. Everything shown is measured or reported by the
// browser on this machine; nothing is estimated from averages or invented.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AppShell, PageHeader } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Alert } from '../ui/empty-state.tsx';
import { LatencyBadge, LATENCY_GRADES } from '../ui/badge.tsx';
import { Icon } from '../ui/icons.tsx';
import { errorMessage } from '../ui/format.ts';
import { M_PROC_US } from '../audio/worklets/meter-math.ts';
import type { LatencyResult } from '../audio/latency-test.ts';
import { AudioCheck, capabilities, checkNetwork, type Capabilities, type NetCheck } from './audio-check.ts';
import { loadPrefs } from './prefs.ts';
import './studio.css';

const CAP_TEXT: Record<keyof Capabilities, [string, string]> = {
  audioWorklet: ['AudioWorklet', 'Required. Real-time audio processing off the main thread.'],
  crossOriginIsolated: ['Shared memory (cross-origin isolated)', 'Lets audio threads exchange samples without the page thread. Without it, meters and the low-latency transport use slower messages.'],
  webCodecsOpusEncode: ['WebCodecs Opus encoder', 'Needed to send with the low-latency transport (2.5–10 ms frames). Otherwise standard WebRTC is used.'],
  webCodecsOpusDecode: ['WebCodecs Opus decoder', 'Needed to receive the low-latency transport.'],
  setSinkId: ['Output device selection', 'Choose headphones/interface output from the page.'],
  jitterBufferTarget: ['WebRTC jitter buffer hint', 'Lets us ask the browser for a smaller receive buffer on standard WebRTC audio.'],
  renderSizeHint: ['Configurable audio block size', 'Chrome 153+: 64-frame processing for lower delay.'],
  webMidi: ['Web MIDI', 'MIDI controllers (planned for instrument features).'],
  outputLatency: ['Output latency reporting', 'The browser reports how long audio takes to reach the device.'],
};

export default function Diagnostics() {
  const check = useMemo(() => new AudioCheck(), []);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [net, setNet] = useState<NetCheck | null>(null);
  const [netBusy, setNetBusy] = useState(false);
  const [loop, setLoop] = useState<LatencyResult | null>(null);
  const [loopBusy, setLoopBusy] = useState(false);
  const [loopErr, setLoopErr] = useState<string | null>(null);
  const procRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    document.title = 'Diagnostics · Jamonline';
    capabilities().then(setCaps);
    runNet();
    return () => { check.close(); };
  }, []);

  // Processing time of the input worklet (moving average, µs per block) vs the block deadline.
  useEffect(() => {
    if (!check.ready.value) return;
    const t = setInterval(() => {
      const v = check.input?.meter.view;
      const info = check.engine?.info();
      if (!v || !info || !procRef.current) return;
      const budgetUs = (info.renderQuantumSize / info.sampleRate) * 1e6;
      const us = v[M_PROC_US];
      procRef.current.textContent = us > 0 ? `${us.toFixed(1)} µs per block (${((us / budgetUs) * 100).toFixed(2)} % of the ${budgetUs.toFixed(0)} µs deadline)` : 'not reported by this browser';
    }, 500);
    return () => clearInterval(t);
  }, [check.ready.value]);

  const runNet = async () => { setNetBusy(true); setNet(await checkNetwork()); setNetBusy(false); };
  const runLoop = async () => {
    setLoopBusy(true); setLoopErr(null); setLoop(null);
    try { setLoop(await check.loopback()); } catch (e) { setLoopErr(errorMessage(e)); }
    setLoopBusy(false);
  };
  const info = check.engine?.info();

  return (
    <AppShell>
      <PageHeader title="Diagnostics" description="What this browser and computer can do for real-time audio, measured here." actions={<Button href="/setup" variant="secondary" icon="sliders">Audio setup</Button>} />

      <div class="diag-grid">
        <section class="diag-card" aria-labelledby="d-audio">
          <h2 id="d-audio" class="panel-title">Audio device</h2>
          {!check.ready.value ? (
            <>
              <p class="muted">Starts your saved input ({loadPrefs().setupDone ? 'from setup' : 'system default'}) to read timing from the browser.</p>
              <Button variant="primary" icon="mic" onClick={() => check.start()}>Start audio</Button>
              {check.error.value && <Alert tone="danger">{check.error.value}</Alert>}
            </>
          ) : info && (
            <dl class="kv mono">
              <div><dt>Sample rate</dt><dd>{info.sampleRate} Hz</dd></div>
              <div><dt>Block size</dt><dd>{info.renderQuantumSize} frames ({((info.renderQuantumSize / info.sampleRate) * 1000).toFixed(2)} ms){info.renderSizeHintSupported ? '' : ' · fixed by browser'}</dd></div>
              <div><dt>Base latency</dt><dd>{info.baseLatencyMs == null ? 'not reported' : info.baseLatencyMs.toFixed(1) + ' ms'}</dd></div>
              <div><dt>Output latency</dt><dd>{info.outputLatencyMs == null ? 'not reported' : info.outputLatencyMs.toFixed(1) + ' ms'}</dd></div>
              <div><dt>Input</dt><dd>{check.inputLabel.value || 'default'} · {check.input?.settings.sampleRate ?? '?'} Hz · {check.input?.settings.channelCount ?? '?'} ch</dd></div>
              <div><dt>Voice processing</dt><dd>{check.input?.settings.echoCancellation || check.input?.settings.noiseSuppression || check.input?.settings.autoGainControl ? 'ON (browser did not honour our request)' : 'off (clean instrument signal)'}</dd></div>
              <div><dt>Input processing</dt><dd><span ref={procRef}>measuring…</span></dd></div>
            </dl>
          )}
        </section>

        <section class="diag-card" aria-labelledby="d-loop">
          <h2 id="d-loop" class="panel-title">Local round-trip latency</h2>
          <p class="muted">Loop your interface output back into its input with a cable (levels low), or hold the mic near a speaker. Measures input + output delay of this computer, which adds to every network path.</p>
          <Button variant="secondary" icon="waveform" onClick={runLoop} loading={loopBusy} disabled={!check.input}>Run loopback test</Button>
          {loopErr && <Alert tone="danger">{loopErr}</Alert>}
          {loop && (loop.samples.length === 0
            ? <Alert tone="warn">No chirp detected. Check the loop and input level.</Alert>
            : <p class="latency-result"><LatencyBadge ms={loop.medianMs} label="Local round trip" /> <span class="mono muted">n={loop.samples.length}, {loop.minMs.toFixed(1)}–{loop.maxMs.toFixed(1)} ms, IQR {loop.iqrMs.toFixed(1)} ms</span></p>)}
        </section>

        <section class="diag-card" aria-labelledby="d-net">
          <h2 id="d-net" class="panel-title">Network</h2>
          {netBusy && <p aria-busy="true">Checking…</p>}
          {net && (
            <dl class="kv mono">
              <div><dt>Server round trip</dt><dd>{net.httpRttMs == null ? 'unreachable' : Math.round(net.httpRttMs) + ' ms (HTTPS)'}</dd></div>
              <div><dt>Public address (STUN)</dt><dd>{net.srflx ? 'found: direct P2P likely' : 'not found'}</dd></div>
              <div><dt>Relay (TURN)</dt><dd>{net.relay ? 'available' : net.turnConfigured ? 'configured, unreachable' : 'not configured'}</dd></div>
            </dl>
          )}
          <p class="muted small">Musician-to-musician latency (network one-way, jitter, loss, direct vs relayed) is measured live per connection inside a room.</p>
          <Button variant="ghost" icon="refresh" onClick={runNet} loading={netBusy}>Run again</Button>
        </section>

        <section class="diag-card" aria-labelledby="d-caps">
          <h2 id="d-caps" class="panel-title">Browser capabilities</h2>
          {caps && (
            <ul class="caps-list">
              {(Object.keys(CAP_TEXT) as (keyof Capabilities)[]).map((k) => (
                <li class={caps[k] ? 'ok' : 'no'}>
                  <Icon name={caps[k] ? 'check' : 'close'} size={16} />
                  <div><strong>{CAP_TEXT[k][0]}</strong><span class="muted small">{CAP_TEXT[k][1]}</span></div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section class="diag-card diag-wide" aria-labelledby="d-scale">
          <h2 id="d-scale" class="panel-title">Latency scale</h2>
          <ul class="grade-list">
            {LATENCY_GRADES.map((g) => <li><LatencyBadge ms={g.max === Infinity ? 60 : g.max - 1} compact /> <span><strong>{g.label}</strong> {g.advice}</span></li>)}
          </ul>
          <p class="muted small">Approximate guidance, not guarantees. Network RTT is not the same as audio latency: audio adds capture, encoding, buffering, decoding and playback on top of the one-way network time.</p>
        </section>
      </div>
    </AppShell>
  );
}

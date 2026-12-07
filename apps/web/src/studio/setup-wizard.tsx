// Audio setup wizard (/setup): instrument → input → output → level check → monitoring → network → latency.
import { useEffect, useMemo, useState } from 'preact/hooks';
import { useSignal } from '@preact/signals';
import { INSTRUMENTS, type Instrument } from '@jam/protocol';
import { AppShell, PageHeader } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Field, Select, Switch } from '../ui/field.tsx';
import { Alert } from '../ui/empty-state.tsx';
import { Fader, Meter } from '../ui/slider-controls.tsx';
import { LatencyBadge } from '../ui/badge.tsx';
import { Icon } from '../ui/icons.tsx';
import { label, errorMessage } from '../ui/format.ts';
import { navigate, query } from '../router.ts';
import { AudioCheck, checkNetwork, type NetCheck } from './audio-check.ts';
import { watchMeter } from './meters.ts';
import { loadPrefs, savePrefs, type AudioPrefs } from './prefs.ts';
import type { LatencyResult } from '../audio/latency-test.ts';
import './studio.css';

const STEPS = ['Instrument', 'Input', 'Output', 'Level', 'Monitoring', 'Network', 'Latency'] as const;

export default function SetupWizard() {
  const [step, setStep] = useState(0);
  const [prefs, setPrefs] = useState<AudioPrefs>(loadPrefs());
  const check = useMemo(() => new AudioCheck(), []);
  useEffect(() => () => { check.close(); }, []);
  useEffect(() => { document.title = 'Audio setup · Jamonline'; }, []);

  const update = (p: Partial<AudioPrefs>) => setPrefs(savePrefs(p));
  const next = () => setStep((s) => Math.min(STEPS.length - 1, s + 1));
  const back = () => setStep((s) => Math.max(0, s - 1));
  const finish = () => { savePrefs({ setupDone: true }); check.close(); navigate(query.value.get('next') ?? '/rooms'); };

  return (
    <AppShell width="form">
      <PageHeader eyebrow={`Step ${step + 1} of ${STEPS.length}`} title="Audio setup" description="About two minutes. Settings are saved on this device." />
      <ol class="wizard-steps" aria-label="Setup progress">
        {STEPS.map((s, i) => <li class={i === step ? 'current' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>{i < step ? <Icon name="check" size={14} /> : <span class="mono">{i + 1}</span>} {s}</li>)}
      </ol>
      <section class="wizard-panel">
        {step === 0 && <StepInstrument prefs={prefs} update={update} />}
        {step === 1 && <StepInput prefs={prefs} update={update} check={check} />}
        {step === 2 && <StepOutput prefs={prefs} update={update} check={check} />}
        {step === 3 && <StepLevel prefs={prefs} update={update} check={check} />}
        {step === 4 && <StepMonitor prefs={prefs} update={update} check={check} />}
        {step === 5 && <StepNetwork />}
        {step === 6 && <StepLatency check={check} />}
      </section>
      <div class="wizard-nav">
        <Button variant="ghost" onClick={back} disabled={step === 0}>Back</Button>
        <span class="spacer" />
        {step < STEPS.length - 1
          ? <Button variant="primary" iconEnd="arrow-right" onClick={next} disabled={step === 1 && !check.ready.value}>Continue</Button>
          : <Button variant="primary" icon="check" onClick={finish}>Finish and find a room</Button>}
      </div>
    </AppShell>
  );
}

type StepProps = { prefs: AudioPrefs; update: (p: Partial<AudioPrefs>) => void; check: AudioCheck };

function StepInstrument({ prefs, update }: Omit<StepProps, 'check'>) {
  return (
    <>
      <h2 class="step-title">What are you playing?</h2>
      <Field label="Main instrument" hint="Shown to other musicians on your channel strip.">
        <Select value={prefs.instrument ?? ''} placeholder="Choose an instrument" options={INSTRUMENTS.map((i) => ({ value: i, label: label(i) }))}
          onChange={(e) => update({ instrument: ((e.target as HTMLSelectElement).value || null) as Instrument | null })} />
      </Field>
      <details class="guide">
        <summary>How to connect your gear</summary>
        <dl>
          <dt>USB audio interface</dt><dd>Plug the instrument or mic into the interface, the interface into the computer. It appears as an input device. Use its headphone output and turn on its direct monitoring knob or switch if it has one: zero-delay monitoring of yourself.</dd>
          <dt>USB microphone</dt><dd>Appears as an input device. Use headphones plugged into the mic (if it has a jack) or the computer.</dd>
          <dt>Guitar multi-effects or amp modeller with USB</dt><dd>Most act as a USB interface. Select it as the input; set its output level so your loudest playing peaks around -6 dB here.</dd>
          <dt>Digital keyboard or piano</dt><dd>Run its line or headphone output into an interface input (stereo pair if available). Keyboards with USB audio appear as an input device directly. USB-MIDI alone carries notes, not sound.</dd>
          <dt>MIDI controller</dt><dd>MIDI controllers send notes, not audio. Play a software instrument in your DAW and route its audio here through a virtual audio device.</dd>
          <dt>DAW and virtual audio devices</dt><dd>BlackHole (macOS), VB-Cable (Windows) or PipeWire/JACK (Linux) let you send a DAW's output here as an input. Each hop adds buffering; keep the DAW buffer at 128 samples or lower.</dd>
          <dt>Bluetooth headphones</dt><dd>Avoid them for playing: Bluetooth adds roughly 100–300 ms of delay. Fine for listening-only.</dd>
        </dl>
      </details>
    </>
  );
}

function StepInput({ prefs, update, check }: StepProps) {
  const busy = useSignal(false);
  const start = async () => {
    busy.value = true;
    await check.start(prefs);
    if (check.notice.value) update({ sampleRate: 0 });
    busy.value = false;
  };
  const reopen = async (p: Partial<AudioPrefs>) => {
    const np = { ...prefs, ...p };
    update(p);
    try { await check.openInput(np); } catch (e) { check.error.value = errorMessage(e); }
  };
  const d = check.devices.value;
  return (
    <>
      <h2 class="step-title">Choose your input</h2>
      <p class="muted">Browsers apply voice processing (echo cancellation, noise suppression, auto gain) by default. Jamonline turns all of it off for instruments so you get the clean signal.</p>
      {!check.ready.value ? (
        <Button variant="primary" icon="mic" loading={busy.value} onClick={start}>Allow audio input</Button>
      ) : d && (
        <div class="grid-2">
          <Field label="Input device" hint={d.labelsAvailable ? undefined : 'Device names appear after permission is granted.'}>
            <Select value={prefs.inputId} options={[{ value: 'default', label: 'System default' }, ...d.inputs.filter((x) => x.deviceId && x.deviceId !== 'default').map((x) => ({ value: x.deviceId, label: x.label || 'Unnamed input' }))]}
              onChange={(e) => reopen({ inputId: (e.target as HTMLSelectElement).value })} />
          </Field>
          <Field label="Channels" hint="Mono for one instrument or mic. Stereo for keyboards, stereo effects or a submix.">
            <Select value={`${prefs.channels}:${prefs.routing}`} options={[
              { value: '1:mono-left', label: 'Mono, input 1 (left)' }, { value: '1:mono-right', label: 'Mono, input 2 (right)' },
              { value: '1:mono-sum', label: 'Mono, inputs 1+2 summed' }, { value: '2:stereo', label: 'Stereo, inputs 1+2' },
            ]} onChange={(e) => { const [c, r] = (e.target as HTMLSelectElement).value.split(':'); reopen({ channels: Number(c) as 1 | 2, routing: r as AudioPrefs['routing'] }); }} />
          </Field>
          <Field label="Sample rate" hint="Device default matches your interface and avoids extra conversion. Higher rates shorten each audio block (96 kHz: about 1.3 ms) if your interface runs at that rate too.">
            <Select value={String(prefs.sampleRate)} options={[{ value: '0', label: 'Device default (recommended)' }, { value: '44100', label: '44.1 kHz' }, { value: '48000', label: '48 kHz' }, { value: '88200', label: '88.2 kHz' }, { value: '96000', label: '96 kHz' }]}
              onChange={async (e) => { update({ sampleRate: Number((e.target as HTMLSelectElement).value) }); await check.close(); }} />
          </Field>
          <Field label="Processing block" hint="Smaller = lower delay, more CPU. Only Chrome 153+ honours this.">
            <Select value={String(prefs.renderSize)} options={[{ value: '64', label: '64 frames (~1.3 ms)' }, { value: '128', label: '128 frames (default, ~2.7 ms)' }, { value: '256', label: '256 frames (~5.3 ms, older laptops)' }]}
              onChange={async (e) => { update({ renderSize: Number((e.target as HTMLSelectElement).value) as 64 | 128 | 256 }); await check.close(); }} />
          </Field>
        </div>
      )}
      {check.ready.value && check.engine && (
        <p class="mono muted small">Running at {check.engine.info().sampleRate} Hz, {check.engine.info().renderQuantumSize}-frame blocks. Input: {check.inputLabel.value || 'default'} ({check.input?.settings.channelCount ?? '?'} ch{check.input?.settings.echoCancellation ? ', echo cancellation ON (browser ignored our request)' : ''}).</p>
      )}
      {!check.ready.value && (prefs.sampleRate !== 0 || prefs.renderSize !== 128) && <p class="muted small">Changed sample rate or block size takes effect when audio starts.</p>}
      {check.notice.value && <Alert tone="info" live>{check.notice.value}</Alert>}
      {check.error.value && <Alert tone="danger" live>{check.error.value}</Alert>}
      <InterfaceGuide />
    </>
  );
}

/** Practical notes for audio interfaces, multi-effects units and USB mics. */
function InterfaceGuide() {
  return (
    <details class="guide">
      <summary>Using an audio interface, multi-effects unit or USB mic</summary>
      <dl>
        <div><dt>What works</dt><dd>Anything your computer lists as a sound input: audio interfaces (Focusrite, Behringer, MOTU, Audient and others), guitar multi-effects and modellers with USB audio (Line 6 Helix and POD, Boss GT, Fractal, Kemper, Zoom, NUX), USB microphones and digital mixers.</dd></div>
        <div><dt>Windows and ASIO</dt><dd>Browsers cannot use ASIO drivers. They use the normal Windows driver that your interface also installs. Close your DAW or set it to share the device, and in Windows sound settings turn off "Enhancements" for the input. If you hear nothing, unplug and replug the device and reload this page.</dd></div>
        <div><dt>Which inputs</dt><dd>Browsers see the first two inputs of an interface. Plug your instrument into input 1 or 2, then choose left, right, both summed, or stereo above. A multi-effects unit usually sends its processed stereo output on inputs 1+2: choose Stereo.</dd></div>
        <div><dt>Sample rate</dt><dd>Keep "Device default" unless you know your interface's rate. If the rates don't match and your browser can't convert, Jamonline switches to the device rate for you.</dd></div>
        <div><dt>Headphones</dt><dd>Listen through the interface's headphone output. Turn on its direct monitoring to hear yourself with no delay, and leave monitoring off here.</dd></div>
      </dl>
    </details>
  );
}

function StepOutput({ prefs, update, check }: StepProps) {
  const d = check.devices.value;
  const sinkOk = !!check.engine?.info().sinkIdSupported;
  return (
    <>
      <h2 class="step-title">Choose where you hear the jam</h2>
      <p class="muted">Use wired headphones. Speakers leak into your microphone and everyone hears an echo of themselves.</p>
      {sinkOk && d ? (
        <Field label="Output device">
          <Select value={prefs.outputId} options={[{ value: 'default', label: 'System default' }, ...d.outputs.filter((x) => x.deviceId && x.deviceId !== 'default').map((x) => ({ value: x.deviceId, label: x.label || 'Unnamed output' }))]}
            onChange={async (e) => { const id = (e.target as HTMLSelectElement).value; update({ outputId: id }); await check.setOutput(id).catch(() => {}); }} />
        </Field>
      ) : <Alert tone="info">This browser does not let websites choose the output device. Sound goes to your system default output; change it in your operating system's sound settings.</Alert>}
      <Button variant="secondary" icon="speaker" onClick={() => check.testTone()} disabled={!check.engine}>Play test tone</Button>
    </>
  );
}

function StepLevel({ prefs, update, check }: StepProps) {
  const m = useMemo(() => watchMeter('setup-in', () => check.input?.meter.view ?? null), [check.input]);
  useEffect(() => m.dispose, [m]);
  return (
    <>
      <h2 class="step-title">Check your level</h2>
      <p class="muted">Play the loudest part you'll play tonight. Aim for peaks around -12 to -6 dB. If the clip light comes on, turn down the gain knob on your interface first; this software gain comes after the converter and cannot fix clipping that already happened.</p>
      <div class="level-check">
        <Meter db={m.db} orientation="horizontal" thickness={14} />
        <span class={'clip-lamp' + (m.clip.value ? ' on' : '')} role="status">{m.clip.value ? 'Clipping' : 'No clipping'}</span>
      </div>
      <div class="level-gain">
        <Fader label="Input gain" value={prefs.gainDb} min={-24} max={24} height={140} onInput={(db) => check.input?.setGainDb(db)} onChange={(db) => update({ gainDb: db })} />
        <p class="muted small">Software gain, -24 to +24 dB. Double-click to reset.</p>
      </div>
      {!check.input && <Alert tone="warn">Audio isn't running. Go back one step and allow audio input.</Alert>}
    </>
  );
}

function StepMonitor({ prefs, update, check }: StepProps) {
  useEffect(() => { check.setMonitor(prefs.monitor); return () => check.setMonitor(false); }, [prefs.monitor]);
  return (
    <>
      <h2 class="step-title">Hearing yourself</h2>
      <div class="grid-2">
        <div class="explain">
          <h3>Hardware direct monitoring (best)</h3>
          <p>Most audio interfaces have a "direct monitor" knob or switch. You hear yourself with no delay at all. Use it if you have it, and leave software monitoring off.</p>
        </div>
        <div class="explain">
          <h3>Software monitoring</h3>
          <p>Routes your input through the browser to your headphones. Adds your device's input and output delay{check.engine ? ` (output path here ≈ ${((check.engine.info().baseLatencyMs ?? 0) + (check.engine.info().outputLatencyMs ?? 0)).toFixed(1)} ms, plus input)` : ''}. Useful for USB mics without a headphone jack.</p>
        </div>
      </div>
      <Switch label="Software monitoring" hint="You can change this any time from your channel strip." checked={prefs.monitor} onChange={(on) => update({ monitor: on })} />
    </>
  );
}

function StepNetwork() {
  const [res, setRes] = useState<NetCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); setRes(await checkNetwork()); setBusy(false); };
  useEffect(() => { run(); }, []);
  return (
    <>
      <h2 class="step-title">Network check</h2>
      <p class="muted">For jamming, a wired Ethernet connection matters more than raw speed. Wi-Fi adds jitter that forces bigger buffers. Jam audio uses roughly 0.2–0.35 Mbit/s up and down per other musician (more people, more upload).</p>
      {busy && <p aria-busy="true">Checking…</p>}
      {res && (
        <ul class="checklist">
          <li class={res.httpRttMs !== null ? 'ok' : 'bad'}><Icon name={res.httpRttMs !== null ? 'check' : 'alert'} size={16} /> Server reachable{res.httpRttMs !== null && <span class="mono"> · {Math.round(res.httpRttMs)} ms round trip (HTTPS, includes server time)</span>}</li>
          <li class={res.srflx ? 'ok' : 'warn'}><Icon name={res.srflx ? 'check' : 'alert'} size={16} /> {res.srflx ? 'Direct peer-to-peer connections look possible (public address discovered).' : 'Could not discover your public address. Direct connections may fail; a relay will be used if available.'}</li>
          <li class={res.relay ? 'ok' : res.turnConfigured ? 'warn' : 'neutral'}><Icon name={res.relay ? 'check' : 'info'} size={16} /> {res.relay ? 'Relay (TURN) fallback available for restrictive networks.' : res.turnConfigured ? 'Relay server configured but not reachable from this network.' : 'No relay server configured on this deployment. Very strict networks (some corporate or campus Wi-Fi) may not connect.'}</li>
        </ul>
      )}
      <p class="muted small">Browsers can't send raw ping or UDP tests, so the real musician-to-musician latency is measured once you're in a room with someone (shown per musician in the studio).</p>
      <Button variant="secondary" icon="refresh" onClick={run} loading={busy}>Run again</Button>
    </>
  );
}

function StepLatency({ check }: { check: AudioCheck }) {
  const [res, setRes] = useState<LatencyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [prog, setProg] = useState(0);
  const info = check.engine?.info();
  const run = async () => {
    setBusy(true); setErr(null); setRes(null); setProg(0);
    try { setRes(await check.loopback((i) => setProg(i + 1))); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <>
      <h2 class="step-title">Understanding latency</h2>
      <p class="muted">Latency is the delay between someone playing and you hearing it. Under about 20 ms feels like being in the same room. 20–35 ms is good. Past 50 ms, tight playing gets hard. Distance matters: light in fibre takes about 1 ms per 100 km each way, so nothing can make a cross-continent jam feel local.</p>
      <h3 class="sub">Your side of the chain</h3>
      <p class="mono">{info ? `Browser output path ≈ ${((info.baseLatencyMs ?? 0) + (info.outputLatencyMs ?? 0)).toFixed(1)} ms (reported by the browser; input delay is not reported).` : 'Start audio in step 2 to see your device figures.'}</p>
      <h3 class="sub">Measure it for real (optional)</h3>
      <p class="muted">Connect your interface's output to its input with a cable (turn levels down first), or hold the mic near the speaker at low volume. We play short chirps and time when they come back: that is your full local round trip, input + output.</p>
      <Button variant="secondary" icon="waveform" onClick={run} loading={busy} disabled={!check.input}>Run loopback test</Button>
      {busy && <p class="mono" aria-live="polite">Chirp {prog} of 8…</p>}
      {err && <Alert tone="danger">{err}</Alert>}
      {res && (res.samples.length === 0
        ? <Alert tone="warn" title="No chirp detected">Check the cable or raise the speaker volume slightly, and make sure the input shows a level.</Alert>
        : <div class="latency-result"><LatencyBadge ms={res.medianMs} label="Local round trip" /><span class="mono muted">median of {res.samples.length} (spread {res.minMs.toFixed(1)}–{res.maxMs.toFixed(1)} ms, {res.failures} missed)</span></div>)}
    </>
  );
}

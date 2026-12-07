// Live virtual studio (/r/:id). Lobby → live session. Layout: transport bar, participants,
// mode workspace, mixer console, collapsible chat. Performance mode hides everything but the essentials.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useSignal } from '@preact/signals';
import { LIMITS, type RoomSummary } from '@jam/protocol';
import { api } from '../api.ts';
import { startWithName } from '../guest.ts';
import { me, meLoaded } from '../session.ts';
import { navigate, query } from '../router.ts';
import { Button, IconButton } from '../ui/button.tsx';
import { Icon, type IconName } from '../ui/icons.tsx';
import { Announcer, announce } from '../ui/announce.tsx';
import { Badge, LatencyBadge } from '../ui/badge.tsx';
import { Fader, PanKnob, Meter, faderPos, formatDb } from '../ui/slider-controls.tsx';
import { rememberMaster, rememberStrip } from './mix-memory.ts';
import { diagnose, type HealthInput } from './health.ts';
import { resetMeterRate, setMeterRate, type MeterWatch } from './meters.ts';
import { Field, Input } from '../ui/field.tsx';
import { Toaster, toast } from '../ui/toast.tsx';
import { Alert } from '../ui/empty-state.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Wordmark } from '../ui/shell.tsx';
import { MODE_INFO, label, errorMessage } from '../ui/format.ts';
import { JamSession, type RemoteInfo } from './session.ts';
import { TunerDialog } from './tuner.tsx';
import { Stage, InviteDialog, ConnectionDetails, useAnnouncements, useMeter } from './stage.tsx';
import { loadPrefs, LOW_POWER, savePrefs } from './prefs.ts';
import { intervalMs, intervalProgress } from './interval.ts';
import './studio.css';

export default function Studio({ params }: { params: Record<string, string> }) {
  const id = params.id;
  const [summary, setSummary] = useState<RoomSummary | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const session = useMemo(() => new JamSession(id), [id]);

  useEffect(() => {
    api.room(id).then((r) => setSummary(r.room)).catch((e) => setLoadErr(errorMessage(e)));
    return () => { session.leave(); };
  }, [id]);

  useEffect(() => { document.title = (summary?.name ?? 'Studio') + ' · Jamonline'; }, [summary]);

  const st = session.status.value;
  return (
    <div class="studio-root">
      {st === 'live' || st === 'reconnecting' ? <LiveStudio s={session} /> : (
        <Lobby s={session} summary={summary} loadErr={loadErr} />
      )}
      <Toaster />
    </div>
  );
}

// ---------------------------------------------------------------------------
function Lobby({ s, summary, loadErr }: { s: JamSession; summary: RoomSummary | null; loadErr: string | null }) {
  const invite = query.value.get('invite') ?? undefined;
  const listenLink = query.value.get('listen') === '1';
  const pw = useSignal('');
  const prefs = loadPrefs();
  const busy = s.status.value === 'joining';
  const err = s.error.value;
  const needsPw = summary?.hasPassword && !invite;
  const ended = s.status.value === 'ended';

  const signedIn = !!me.value;
  const guestName = useSignal(localStorage.getItem('jam.guestName') ?? '');
  const join = (asSpectator: boolean) => {
    if (needsPw && !pw.value && !asSpectator) return;
    const name = guestName.value.trim();
    const prepare = signedIn ? undefined : async () => { await startWithName(name); };
    s.join({ invite, password: pw.value || undefined, asSpectator }, prepare);
  };

  return (
    <main class="lobby">
      <header class="lobby-top"><Wordmark href="/home" /></header>
      <section class="lobby-card" aria-labelledby="lobby-title">
        {loadErr ? (
          <>
            <h1 id="lobby-title" class="lobby-title">Room unavailable</h1>
            <Alert tone="danger">{loadErr}</Alert>
            <Button href="/rooms" variant="secondary">Browse rooms</Button>
          </>
        ) : !summary ? <div class="page-loading" aria-busy="true" /> : (
          <>
            <p class="eyebrow">{MODE_INFO[summary.mode].label}</p>
            <h1 id="lobby-title" class="lobby-title">{summary.name}</h1>
            {summary.description && <p class="lobby-desc">{summary.description}</p>}
            <dl class="lobby-facts">
              <div><dt>In the room</dt><dd>{summary.occupancy} / {summary.capacity}</dd></div>
              <div><dt>Tempo</dt><dd>{summary.bpm} BPM · {summary.timeSig[0]}/{summary.timeSig[1]}</dd></div>
              <div><dt>Host</dt><dd>{summary.hostName}</dd></div>
            </dl>
            <p class="lobby-mode">{MODE_INFO[summary.mode].summary}</p>

            <div class="lobby-device">
              <Icon name="mic" />
              <div>
                <strong>{prefs.setupDone ? 'Audio set up on this device' : 'Audio not set up yet'}</strong>
                <p>{prefs.setupDone
                  ? `${prefs.channels === 2 ? 'Stereo' : 'Mono'} input · monitoring ${prefs.monitor ? 'on' : 'off'} · ${prefs.transport === 'auto' ? 'automatic transport' : prefs.transport === 'codec' ? 'low-latency transport' : 'standard WebRTC transport'}`
                  : 'Joining uses your default input. The 2-minute setup picks your interface, checks levels and estimates latency.'}</p>
              </div>
              <Button size="sm" variant="ghost" href={'/setup?next=' + encodeURIComponent(location.pathname + location.search)}>{prefs.setupDone ? 'Change' : 'Set up audio'}</Button>
            </div>

            {meLoaded.value && !signedIn && (
              <Field label="Your name" hint={<>No sign-up needed. Have a password? <a href={'/login?next=' + encodeURIComponent(location.pathname + location.search)}>Log in</a> instead.</>}>
                <Input autocomplete="nickname" maxLength={40} placeholder="Guest musician" value={guestName.value}
                  onInput={(e) => (guestName.value = (e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && join(false)} />
              </Field>
            )}
            {needsPw && (
              <Field label="Room password">
                <Input type="password" autocomplete="off" value={pw.value} onInput={(e) => (pw.value = (e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => e.key === 'Enter' && join(false)} />
              </Field>
            )}
            {err && <Alert tone={ended ? 'info' : 'danger'} live>{err}</Alert>}
            {listenLink ? (
              <div class="lobby-actions">
                <Button variant="primary" size="lg" icon="headphones" loading={busy} onClick={() => join(true)}>{ended ? 'Listen again' : 'Listen to the jam'}</Button>
                <Button variant="ghost" onClick={() => join(false)} disabled={busy || (!!needsPw && !pw.value)}>Play instead</Button>
              </div>
            ) : (
              <div class="lobby-actions">
                <Button variant="primary" size="lg" icon="headphones" loading={busy} disabled={!!needsPw && !pw.value} onClick={() => join(false)}>
                  {ended ? 'Rejoin session' : signedIn ? 'Enter studio' : 'Join jam'}
                </Button>
                <Button variant="ghost" onClick={() => join(true)} disabled={busy}>Just listen</Button>
              </div>
            )}
            <p class="lobby-hint">{listenLink
              ? 'Listeners hear everyone but are not heard, and no microphone is used.'
              : `Up to ${LIMITS.meshMusicians} people play; anyone after that joins as a listener. Use wired headphones: speakers feed back into your microphone and echo for everyone.`}</p>
          </>
        )}
      </section>
    </main>
  );
}

// ---------------------------------------------------------------------------
function LiveStudio({ s }: { s: JamSession }) {
  const wide = window.innerWidth >= 1100;
  const chatOpen = useSignal(window.innerWidth > 1280);
  const mixerOpen = useSignal(wide);
  const mixerEl = useRef<HTMLElement>(null);
  // Low power: calmer visuals (meters at 15 per second, no animations) for the length of the session.
  useEffect(() => {
    if (!s.lowPower) return;
    setMeterRate(LOW_POWER.meterHz);
    document.documentElement.classList.add('low-power');
    return () => { resetMeterRate(); document.documentElement.classList.remove('low-power'); };
  }, []);
  // On a phone the mixer sits below the stage: bring it into view when it is opened, not just render it off-screen.
  useEffect(() => mixerOpen.subscribe((open) => {
    if (!open || window.innerWidth > 760) return;
    requestAnimationFrame(() => mixerEl.current?.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  }), []);
  const perf = useSignal(false);
  const muted = useSignal(false);
  const showKeys = useSignal(false);
  const showInvite = useSignal(false);
  const showTuner = useSignal(false);
  const showDetails = useSignal(false);
  const room = s.room.value!;
  const remotes = [...s.remotes.value.values()];
  const musicians = remotes.filter((r) => r.peer.role !== 'spectator');
  useAnnouncements(s);

  useEffect(() => { s.setChatOpen(chatOpen.value); }, [chatOpen.value]);

  const toggleMute = () => {
    if (s.isSpectator) return;
    muted.value = !muted.value;
    s.setMuted(muted.value);
    announce(muted.value ? 'Muted. Others cannot hear you.' : 'Unmuted. Others hear you.');
  };
  const toggleRec = () => (s.recordingLocal.value ? s.stopRecording() : s.startRecording());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable], [role=slider], dialog') || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'm' && !s.isSpectator) toggleMute();
      else if (k === 'c') chatOpen.value = !chatOpen.value;
      else if (k === 'x') mixerOpen.value = !mixerOpen.value;
      else if (k === 'i') showInvite.value = true;
      else if (k === 't' && !s.isSpectator) showTuner.value = true;
      else if (k === 'p') perf.value = !perf.value;
      else if (k === 'k' && s.isMod) s.toggleMetronome();
      else if (k === 'n' && s.isMod) s.countIn(1);
      else if (k === 'r') toggleRec();
      else if (k === 'b' && s.recordingLocal.value) { s.addMarker('Marker'); toast('Marker added'); }
      else if (k === '?') showKeys.value = true;
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const t = s.lastTake.value;
    if (t) toast.success(`Saved ${t.tracks.length} stems (${Math.round(t.durationSec)} s) to this device.`, { action: { label: 'Open library', run: () => window.open('/recordings', '_blank') } });
  }, [s.lastTake.value]);

  const someoneRecording = room.recording.active && !s.recordingLocal.value;
  const optedOut = remotes.filter((r) => r.peer.noRecord && r.peer.role !== 'spectator').map((r) => r.peer.name);
  const recorderName = room.recording.by ? (remotes.find((r) => r.peer.id === room.recording.by)?.peer.name ?? 'Someone') : null;

  return (
    <div class={'studio' + (perf.value ? ' is-perf' : '') + (chatOpen.value ? ' chat-open' : '') + (mixerOpen.value || perf.value ? ' mixer-open' : '')}>
      <TransportBar s={s} muted={muted.value} onMute={toggleMute} onRec={toggleRec}
        chatOpen={chatOpen.value} onChat={() => (chatOpen.value = !chatOpen.value)}
        mixerOpen={mixerOpen.value} onMixer={() => (mixerOpen.value = !mixerOpen.value)}
        onInvite={() => (showInvite.value = true)} onDetails={() => (showDetails.value = true)} onKeys={() => (showKeys.value = true)} onTuner={() => (showTuner.value = true)} />

      <main id="main" class="studio-work" tabIndex={-1} aria-labelledby="studio-title">
        <h1 id="studio-title" class="sr-only">{s.summary.value?.name ?? 'Studio'}, {MODE_INFO[room.mode].label}</h1>
        {s.status.value === 'reconnecting' && <div class="studio-banner warn" role="status"><Icon name="refresh" size={16} /> Lost the connection to the room server. Audio between musicians may keep going; reconnecting…</div>}
        {someoneRecording && <div class="studio-banner rec" role="status"><span class="rec-dot" aria-hidden="true" /> {recorderName} is recording this session on their device.{s.self.value?.noRecord ? ' You asked not to be recorded, so you are left out.' : ' You can tick "Don\'t record me" on your card.'}</div>}
        {s.recordingLocal.value && optedOut.length > 0 && <div class="studio-banner" role="status"><Icon name="info" size={16} /> {optedOut.join(', ')} asked not to be recorded and {optedOut.length === 1 ? 'is' : 'are'} left out of your recording.</div>}
        {s.inputLost.value && <div class="studio-banner danger" role="alert"><Icon name="alert" size={16} /> Your audio input disconnected. <Button size="sm" variant="secondary" onClick={() => s.reopenInput().catch((e) => toast.error(errorMessage(e)))}>Reconnect input</Button></div>}
        {room.mode !== 'interval' && !s.isSpectator && <JamHealth s={s} onDetails={() => (showDetails.value = true)} />}
        <CountIn s={s} />
        {room.mode !== 'interval' && <TooFar s={s} />}
        {room.mode === 'interval' && <IntervalView s={s} />}
        <Stage s={s} onInvite={() => (showInvite.value = true)} />
      </main>

      {(mixerOpen.value || perf.value) && (
        <section class="studio-mixer" ref={mixerEl} aria-labelledby="mixer-title">
          <div class="mixer-head">
            <h2 id="mixer-title" class="panel-title">Your mix</h2>
            <p class="mixer-note">Only you hear these settings.</p>
            <span class="spacer" />
            <Button size="sm" variant="ghost" icon={perf.value ? 'close' : 'sliders'} aria-pressed={perf.value} onClick={() => (perf.value = !perf.value)}>{perf.value ? 'Exit big mixer' : 'Big mixer'}</Button>
            {!perf.value && <IconButton size="sm" icon="close" label="Hide mixer (X)" onClick={() => (mixerOpen.value = false)} />}
          </div>
          <div class="mixer-strips">
            {!s.isSpectator && <SelfStrip s={s} />}
            {musicians.map((r) => <RemoteStrip key={r.peer.id} s={s} info={r} />)}
            {musicians.length === 0 && <div class="mixer-empty">Channels appear here as musicians join.</div>}
            <MasterStrip s={s} />
          </div>
        </section>
      )}

      {chatOpen.value && <Chat s={s} onClose={() => (chatOpen.value = false)} />}
      <InviteDialog s={s} open={showInvite.value} onClose={() => (showInvite.value = false)} />
      <ConnectionDetails s={s} open={showDetails.value} onClose={() => (showDetails.value = false)} />
      <ShortcutsDialog open={showKeys.value} onClose={() => (showKeys.value = false)} />
      <TunerDialog s={s} open={showTuner.value} onClose={() => (showTuner.value = false)} />
      <Announcer />
    </div>
  );
}

// ---------------------------------------------------------------------------
/** A toolbar button with an icon and a visible text label (label hides on narrow screens only
 *  where the bottom dock shows it under the icon instead). */
function Tool(p: { icon: IconName; text: string; label: string; pressed?: boolean; tone?: 'danger' | 'warn'; disabled?: boolean; onClick: () => void; badge?: number; class?: string }) {
  return (
    <button type="button" class={'tool' + (p.pressed ? ' is-on' : '') + (p.tone ? ' tone-' + p.tone : '') + (p.class ? ' ' + p.class : '')}
      aria-pressed={p.pressed} aria-label={p.label} title={p.label} disabled={p.disabled} onClick={p.onClick}>
      <Icon name={p.icon} size={18} />
      <span class="tool-text" aria-hidden="true">{p.text}</span>
      {!!p.badge && <span class="tool-badge" aria-hidden="true">{p.badge > 9 ? '9+' : p.badge}</span>}
    </button>
  );
}

function TransportBar(p: {
  s: JamSession; muted: boolean; onMute: () => void; onRec: () => void; chatOpen: boolean; onChat: () => void;
  mixerOpen: boolean; onMixer: () => void; onInvite: () => void; onDetails: () => void; onKeys: () => void; onTuner: () => void;
}) {
  const { s } = p;
  const room = s.room.value!;
  const mod = s.isMod;
  const bpm = useSignal(String(room.bpm));
  useEffect(() => { bpm.value = String(room.bpm); }, [room.bpm]);
  const commitBpm = () => {
    const v = Math.round(Number(bpm.value));
    if (v >= 30 && v <= 300 && v !== room.bpm) s.updateRoom({ bpm: v }); else bpm.value = String(room.bpm);
  };
  const beat = s.beat.value;
  const beatInBar = beat >= 0 ? beat % room.timeSig[0] : -1;
  const recLocal = s.recordingLocal.value;
  const unread = s.unread.value;
  return (
    <header class="transport">
      <div class="transport-row">
        <a href="/home" class="transport-home" onClick={() => s.leave()} aria-label="Leave and go to your dashboard"><Wordmark href="/home" /></a>
        <div class="transport-room">
          <span class="transport-name">{s.summary.value?.name}</span>
          <Badge tone={room.mode === 'live' ? 'accent' : 'neutral'}>{MODE_INFO[room.mode].short}</Badge>
          {room.locked && <Badge icon="lock">Locked</Badge>}
        </div>

        <div class="transport-group transport-tempo" role="group" aria-label="Tempo">
          <label class="tempo">
            <span class="sr-only">Tempo in beats per minute{mod ? '' : ' (set by the host)'}</span>
            <input class="tempo-input mono" inputMode="numeric" value={bpm.value} readOnly={!mod} aria-readonly={!mod}
              onInput={(e) => (bpm.value = (e.target as HTMLInputElement).value)} onBlur={commitBpm} onKeyDown={(e) => e.key === 'Enter' && commitBpm()} />
            <span class="tempo-unit" aria-hidden="true">BPM</span>
          </label>
          <select class="sig-select mono" aria-label="Time signature" disabled={!mod} value={room.timeSig.join('/')}
            onChange={(e) => { const [a, b] = (e.target as HTMLSelectElement).value.split('/').map(Number); s.updateRoom({ timeSig: [a, b] }); }}>
            {['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8'].map((t) => <option value={t}>{t}</option>)}
          </select>
          <div class="beats" aria-hidden="true">
            {Array.from({ length: room.timeSig[0] }, (_, i) => <span class={'beat' + (i === beatInBar && room.metronome.running ? ' on' : '') + (i === 0 ? ' one' : '')} />)}
          </div>
        </div>

        <div class="transport-end">
          <button type="button" class="conn-btn" onClick={p.onDetails} aria-label="Connection details">
            <ConnectionPill s={s} />
          </button>
          <IconButton icon="info" label="Keyboard shortcuts (?)" onClick={p.onKeys} class="hide-sm" />
          <Button variant="danger" size="sm" icon="logout" onClick={async () => { await s.leave(); navigate('/home'); }}>Leave</Button>
        </div>
      </div>

      <div class="dock" role="toolbar" aria-label="Session controls">
        {!s.isSpectator && <Tool icon="mute" text={p.muted ? 'Muted' : 'Mute'} label="Mute your instrument (M)" pressed={p.muted} tone="danger" onClick={p.onMute} />}
 {mod && <Tool icon="play" text="Count" label="Count in: one bar of clicks for everyone, then quiet (N)" onClick={() => s.countIn(1)} />}
        {mod && <Tool icon="metronome" text="Click" label={(room.metronome.running ? 'Stop' : 'Start') + ' shared metronome (K)'} pressed={room.metronome.running} onClick={() => s.toggleMetronome()} />}
        <Tool icon="record" text={recLocal ? 'Stop' : 'Record'} label={recLocal ? 'Stop recording (R)' : 'Record stems on this device (R)'} pressed={recLocal} tone="danger" onClick={p.onRec} />
        {recLocal && <Tool icon="marker" text="Marker" label="Add marker (B)" onClick={() => { s.addMarker('Marker'); toast('Marker added'); }} />}
        {!s.isSpectator && <Tool icon="guitar" text="Tune" label="Tuner (T)" onClick={p.onTuner} />}
        <Tool icon="user-plus" text="Invite" label="Invite people (I)" onClick={p.onInvite} />
        <Tool icon="sliders" text="Mixer" label="Show mixer (X)" pressed={p.mixerOpen} onClick={p.onMixer} />
        <Tool icon="chat" text="Chat" label={`Show chat (C)${unread ? `, ${unread} unread` : ''}`} pressed={p.chatOpen} onClick={p.onChat} badge={p.chatOpen ? 0 : unread} />
        {mod && <Tool icon={room.locked ? 'lock' : 'unlock'} text={room.locked ? 'Locked' : 'Lock'} label="Lock room to new musicians" pressed={room.locked} onClick={() => s.updateRoom({ locked: !room.locked })} class="hide-sm" />}
      </div>
    </header>
  );
}

/** Suggests Interval mode when a musician has been too far away to play in time for 10 s. */
/** One line on how tight the jam is and, if not, who is late and why. Not a live region: it updates every second. */
function JamHealth({ s, onDetails }: { s: JamSession; onDetails: () => void }) {
  const more = useSignal(false);
  const peers: HealthInput[] = [];
  for (const r of s.remotes.value.values()) {
    if (!s.strip(r.peer.id)) continue; // only musicians we actually hear
    const st = r.stats;
    peers.push({
      name: r.peer.name, est: r.estLatencyMs, netMs: st.oneWayMs ?? (st.rttMs != null ? st.rttMs / 2 : null), bufferMs: st.jitterBufferMs,
      lossPct: st.lossPct, concealedPct: st.concealedPct, relayed: st.relayed,
    });
  }
  const info = s.engine?.info();
  const items = diagnose(peers, (info?.outputLatencyMs ?? 0) + (info?.baseLatencyMs ?? 0));
  if (!items.length) return null;
  const [first, ...rest] = items;
  return (
    <div class={'jam-health tone-' + first.tone}>
      <span class="jam-health-dot" aria-hidden="true" />
      <span class="sr-only">Jam health: </span>
      <div class="jam-health-text">
        <span>{first.text}</span>
        {more.value && rest.map((i) => <span key={i.name} class={'tone-' + i.tone}>{i.text}</span>)}
      </div>
      {rest.length > 0 && <button type="button" class="link-btn" aria-expanded={more.value} onClick={() => (more.value = !more.value)}>{more.value ? 'Less' : `+${rest.length} more`}</button>}
      <button type="button" class="link-btn" onClick={onDetails}>Details</button>
    </div>
  );
}

function TooFar({ s }: { s: JamSession }) {
  const far = s.farPeers.value;
  const dismissed = useSignal('');
  const busy = useSignal(false);
  const key = far.map((f) => f.id).join();
  if (!far.length || dismissed.value === key) return null;
  const who = far.length === 1 ? `${far[0].name} is` : `${far.map((f) => f.name).join(' and ')} are`;
  const open = async () => {
    busy.value = true;
    try { navigate(await s.openIntervalRoom()); }
    catch (e) { toast.error(errorMessage(e)); busy.value = false; }
  };
  return (
    <div class="studio-banner warn" role="status">
      <Icon name="clock" size={16} />
      <span>{who} about {far[0].ms} ms away on the network. Above 40 ms, playing in time stops working. Interval mode turns the delay into a musical loop: everyone hears the others one loop later, in time.</span>
      {s.isMod && <Button size="sm" variant="secondary" loading={busy.value} onClick={open}>Open an Interval room</Button>}
      <IconButton size="sm" icon="close" label="Dismiss" onClick={() => (dismissed.value = key)} />
    </div>
  );
}

/** Big beat count during a count-in, on the shared clock so everyone sees the same numbers. */
function CountIn({ s }: { s: JamSession }) {
  const room = s.room.value!;
  const m = room.metronome;
  const tick = useSignal(0);
  const active = m.running && !!m.countIn;
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => (tick.value = tick.value + 1), 40);
    return () => clearInterval(id);
  }, [active, m.startAt]);
  if (!active) return null;
  void tick.value;
  const beatMs = 60000 / room.bpm, beats = room.timeSig[0] * m.countIn!;
  const t = s.sharedNow() - m.startAt;
  if (t >= beats * beatMs) return null;
  const n = t < 0 ? null : Math.floor(t / beatMs) % room.timeSig[0] + 1;
  return (
    <div class="count-in" role="status" aria-live="assertive">
      <span class="count-in-label">{t < 0 ? 'Get ready' : 'Count-in'}</span>
      <span class="count-in-beat" aria-hidden="true">{n ?? ''}</span>
      <span class="sr-only">{t < 0 ? 'Count-in starting' : ''}</span>
    </div>
  );
}

function ConnectionPill({ s }: { s: JamSession }) {
  const lats = [...s.remotes.value.values()].map((r) => r.estLatencyMs).filter((x): x is number => x !== null);
  const worst = lats.length ? Math.max(...lats) : null;
  return <LatencyBadge ms={worst} label="Connection, slowest musician" />;
}

function IntervalView({ s }: { s: JamSession }) {
  const room = s.room.value!;
  const bar = useRef<HTMLDivElement>(null);
  const num = useRef<HTMLSpanElement>(null);
  const I = intervalMs(room.bpm, room.timeSig[0], room.intervalBars);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const now = s.sharedNow();
      const p = intervalProgress(now, room.metronome.running ? room.metronome.startAt : 0, I);
      bar.current?.style.setProperty('--p', String(p));
      if (num.current) num.current.textContent = String(Math.floor(p * room.intervalBars) + 1);
      raf = document.hidden ? 0 : requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const vis = () => { if (!document.hidden && !raf) raf = requestAnimationFrame(tick); };
    document.addEventListener('visibilitychange', vis);
    return () => { cancelAnimationFrame(raf); document.removeEventListener('visibilitychange', vis); };
  }, [I, room.metronome.startAt, room.metronome.running]);
  return (
    <div class="overview interval">
      <h2 class="panel-title">Interval jam</h2>
      <p class="muted">This is delayed collaboration, not live playing. Everyone shares the beat grid. What others play during one interval reaches you at the start of the next, perfectly in time but {(I / 1000).toFixed(1)} s later. Play along to what you hear; your part will land on the next interval for everyone else.</p>
      <div class="interval-meter" ref={bar} role="img" aria-label={`Interval of ${room.intervalBars} bars`}>
        <div class="interval-fill" />
        {Array.from({ length: room.intervalBars }, (_, i) => <span class="interval-tick" style={{ left: `${(i / room.intervalBars) * 100}%` }} />)}
      </div>
      <p class="mono interval-read">Bar <span ref={num}>1</span> of {room.intervalBars} · {(I / 1000).toFixed(1)} s per interval</p>
      {s.isMod && (
        <label class="inline-field">Bars per interval
          <select value={String(room.intervalBars)} onChange={(e) => s.updateRoom({ intervalBars: Number((e.target as HTMLSelectElement).value) })}>
            {[1, 2, 4, 8, 16].map((n) => <option value={String(n)}>{n}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
/** Meters in the mixer read against the fader scale beside them (0 dBFS sits at the unity mark). */
const stripMap = (db: number) => faderPos(db, -60, 6);

/** Every strip has the same rows (name, top slot, fader, controls, peak), so faders line up across the console. */
function StripShell(p: { name: string; color?: string; sub?: preact.ComponentChildren; top?: preact.ComponentChildren; children: preact.ComponentChildren; meter: MeterWatch; class?: string }) {
  const m = p.meter;
  const max = m.max.value, clipped = m.clipped.value;
  const text = clipped ? 'Clip' : Number.isFinite(max) && max > -60 ? formatDb(max) : '–';
  return (
    <div class={'strip' + (p.class ? ' ' + p.class : '')} style={p.color ? { '--strip-color': p.color } : undefined}>
      <div class="strip-head"><span class="strip-name" title={p.name}>{p.name}</span><span class="strip-sub">{p.sub ?? ' '}</span></div>
      <div class="strip-top">{p.top}</div>
      {p.children}
      <button type="button" class={'strip-peak mono' + (clipped ? ' on' : max >= -6 ? ' hot' : '')} onClick={m.reset}
        title="Loudest peak since you last clicked here. Click to reset."
        aria-label={`${p.name}: ${clipped ? 'clipped' : 'loudest peak ' + (text === '–' ? 'none yet' : text + ' dB')}. Reset`}>
        {text}
      </button>
    </div>
  );
}

function SelfStrip({ s }: { s: JamSession }) {
  const prefs = s.prefs;
  const inMeter = useMeter('in', () => s.input?.meter.view ?? null);
  const monOn = useSignal(prefs.monitor);
  const stereo = prefs.channels === 2 && !s.lowPower;
  return (
    <StripShell name="Your input" sub={stereo ? 'stereo' : 'mono'} meter={inMeter} class="strip-self">
      {/* Input gain has its own range (±24 dB), so the meter carries its own dBFS scale instead of sharing the fader's. */}
      <Fader label="Input gain" value={prefs.gainDb} min={-24} max={24} defaultValue={0} scale={false}
        meter={<Meter db={stereo ? inMeter.left : inMeter.db} right={stereo ? inMeter.right : undefined} peak={inMeter.hold} ticks={[0, -6, -12, -18, -30, -48]} />}
        onInput={(db) => s.input?.setGainDb(db)} onChange={(db) => { s.prefs = savePrefs({ gainDb: db }); }} />
      <button class={'strip-btn' + (monOn.value ? ' on' : '')} aria-pressed={monOn.value}
        title="Hear your own input through the app (adds a little delay; most interfaces have a zero-latency monitor knob instead)"
        onClick={() => { monOn.value = !monOn.value; s.setMonitor(monOn.value); s.prefs = savePrefs({ monitor: monOn.value }); }}>
        Monitor {monOn.value ? 'on' : 'off'}
      </button>
      {monOn.value && <Fader label="Monitor level" value={prefs.monitorDb} height={90} scale={false} onInput={(db) => s.setMonitor(true, db)} onChange={(db) => { s.prefs = savePrefs({ monitorDb: db }); }} />}
    </StripShell>
  );
}

function RemoteStrip({ s, info }: { s: JamSession; info: RemoteInfo }) {
  const id = info.peer.id;
  const name = info.peer.name;
  const strip = s.strip(id);
  const m = useMeter('peer:' + id, () => s.strip(id)?.meter.view ?? null);
  // The strip owns the state, so hiding the mixer or a re-render never shows a different value than you hear.
  const mute = useSignal(strip?.muted ?? false);
  const solo = useSignal(strip?.soloed ?? false);
  if (!strip) return null;
  const keep = () => rememberStrip(name, { db: strip.getFaderDb(), pan: strip.getPan() });
  const lat = info.estLatencyMs;
  return (
    <StripShell name={name} color={info.peer.color} sub={info.peer.instrument ? label(info.peer.instrument) : undefined} meter={m}
      class={(mute.value ? 'is-muted' : '') + (solo.value ? ' is-solo' : '')}
      top={<PanKnob label={`${name} pan`} value={strip.getPan()} onInput={(v) => strip.setPan(v)} onChange={keep} />}>
      <Fader label={`${name} volume`} value={strip.getFaderDb()} onInput={(db) => strip.setFaderDb(db)} onChange={keep}
        meter={<Meter db={m.left} right={m.right} peak={m.hold} map={stripMap} />} />
      <div class="strip-ms">
        <button type="button" class={'strip-toggle mute' + (mute.value ? ' on' : '')} aria-pressed={mute.value} aria-label={`Mute ${name}`} title="Mute (only for you)"
          onClick={() => { mute.value = !mute.value; strip.setMute(mute.value); }}>M</button>
        <button type="button" class={'strip-toggle solo' + (solo.value ? ' on' : '')} aria-pressed={solo.value} aria-label={`Solo ${name}`} title="Solo (only for you)"
          onClick={() => { solo.value = !solo.value; strip.setSolo(solo.value); }}>S</button>
      </div>
      <span class={'strip-lat mono' + (lat != null && lat > 40 ? ' far' : '')} title="Estimated delay from them to you, one way">{lat == null ? '– ms' : Math.round(lat) + ' ms'}</span>
    </StripShell>
  );
}

function MasterStrip({ s }: { s: JamSession }) {
  const m = useMeter('master', () => s.engine?.masterMeter.view ?? null);
  return (
    <StripShell name="Master" meter={m} class="strip-master">
      <Fader label="Master volume" value={s.mixer?.masterDb ?? 0} onInput={(db) => s.mixer?.setMasterDb(db)} onChange={rememberMaster}
        meter={<Meter db={m.left} right={m.right} peak={m.hold} map={stripMap} />} />
      <label class="strip-mini">
        <span>Click</span>
        <input type="range" min={-40} max={0} step={1} defaultValue={String(s.prefs.metronomeDb)} aria-label="Metronome volume"
          onInput={(e) => s.setMetronomeVolumeDb(Number((e.target as HTMLInputElement).value))}
          onChange={(e) => { s.prefs = savePrefs({ metronomeDb: Number((e.target as HTMLInputElement).value) }); }} />
      </label>
    </StripShell>
  );
}

// ---------------------------------------------------------------------------
function Chat({ s, onClose }: { s: JamSession; onClose: () => void }) {
  const text = useSignal('');
  const list = useRef<HTMLOListElement>(null);
  const lines = s.chat.value;
  useEffect(() => { list.current?.lastElementChild?.scrollIntoView({ block: 'end' }); }, [lines.length]);
  const send = () => { s.sendChat(text.value); text.value = ''; };
  const input = useRef<HTMLInputElement>(null);
  // As an overlay (narrow screens) the chat takes focus and Escape closes it.
  useEffect(() => { if (window.innerWidth < 1100) input.current?.focus(); }, []);
  return (
    <aside class="studio-chat" aria-label="Chat" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div class="chat-head"><h2 class="panel-title">Chat</h2><IconButton size="sm" icon="close" label="Hide chat" onClick={onClose} /></div>
      <ol class="chat-list" ref={list} aria-live="polite">
        {lines.length === 0 && <li class="chat-empty">No messages yet.</li>}
        {lines.map((l) => <li key={l.id} class="chat-line"><span class="chat-name">{l.name}</span> <span class="chat-text"><ChatText text={l.text} /></span></li>)}
      </ol>
      <form class="chat-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input ref={input} aria-label="Message" maxLength={500} placeholder="Message the room" value={text.value} onInput={(e) => (text.value = (e.target as HTMLInputElement).value)} />
        <IconButton icon="arrow-right" label="Send message" type="submit" />
      </form>
    </aside>
  );
}

/** Chat text with this site's own invite links made clickable (other links stay plain text). */
function ChatText({ text }: { text: string }) {
  const re = new RegExp(`${location.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/i/[A-Za-z0-9_-]{10,64}`, 'g');
  const out: (string | preact.JSX.Element)[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    out.push(text.slice(last, m.index));
    out.push(<a href={m[0]}>{m[0]}</a>);
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const keys: [string, string][] = [['M', 'Mute or unmute your instrument'], ['K', 'Start or stop shared metronome (host)'], ['N', 'Count in one bar for everyone (host)'], ['R', 'Start or stop recording'], ['B', 'Add marker while recording'], ['T', 'Tuner'], ['I', 'Invite people'], ['X', 'Show or hide the mixer'], ['P', 'Big mixer'], ['C', 'Show or hide chat'], ['?', 'This list']];
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts" size="sm">
      <dl class="keys">{keys.map(([k, d]) => <div><dt><kbd>{k}</kbd></dt><dd>{d}</dd></div>)}</dl>
    </Dialog>
  );
}


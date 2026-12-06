// Live virtual studio (/r/:id). Lobby → live session. Layout: transport bar, participants,
// mode workspace, mixer console, collapsible chat. Performance mode hides everything but the essentials.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useSignal, useComputed } from '@preact/signals';
import { LIMITS, type Peer, type RoomSummary } from '@jam/protocol';
import { api } from '../api.ts';
import { startWithName } from '../guest.ts';
import { me, meLoaded } from '../session.ts';
import { navigate, query } from '../router.ts';
import { Button, IconButton } from '../ui/button.tsx';
import { Icon, instrumentIcon } from '../ui/icons.tsx';
import { Badge, LatencyBadge } from '../ui/badge.tsx';
import { Fader, PanKnob, Meter } from '../ui/slider-controls.tsx';
import { Field, Input } from '../ui/field.tsx';
import { Toaster, toast } from '../ui/toast.tsx';
import { Alert } from '../ui/empty-state.tsx';
import { Avatar } from '../ui/avatar.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Wordmark } from '../ui/shell.tsx';
import { MODE_INFO, label, errorMessage } from '../ui/format.ts';
import { JamSession, type RemoteInfo } from './session.ts';
import { watchMeter } from './meters.ts';
import { loadPrefs, savePrefs } from './prefs.ts';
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
  const chatOpen = useSignal(window.innerWidth > 1200);
  const perf = useSignal(false);
  const muted = useSignal(false);
  const showKeys = useSignal(false);
  const room = s.room.value!;
  const self = s.self.value!;
  const remotes = [...s.remotes.value.values()];
  const musicians = remotes.filter((r) => r.peer.role !== 'spectator');
  const listeners = remotes.filter((r) => r.peer.role === 'spectator');

  useEffect(() => { s.setChatOpen(chatOpen.value); }, [chatOpen.value]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable], [role=slider]') || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'm' && !s.isSpectator) { muted.value = !muted.value; s.setMuted(muted.value); }
      else if (k === 'c') chatOpen.value = !chatOpen.value;
      else if (k === 'p') perf.value = !perf.value;
      else if (k === 'k' && s.isMod) s.toggleMetronome();
      else if (k === 'r') (s.recordingLocal.value ? s.stopRecording() : s.startRecording());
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
  const recorderName = room.recording.by ? (remotes.find((r) => r.peer.id === room.recording.by)?.peer.name ?? 'Someone') : null;

  return (
    <div class={'studio' + (perf.value ? ' is-perf' : '') + (chatOpen.value ? ' chat-open' : '')}>
      <TransportBar s={s} muted={muted.value} onMute={() => { muted.value = !muted.value; s.setMuted(muted.value); }}
        perf={perf.value} onPerf={() => (perf.value = !perf.value)} chatOpen={chatOpen.value} onChat={() => (chatOpen.value = !chatOpen.value)} onKeys={() => (showKeys.value = true)} />

      {s.status.value === 'reconnecting' && <div class="studio-banner warn" role="status"><Icon name="refresh" size={16} /> Connection to the room server dropped. Audio between musicians may continue; reconnecting…</div>}
      {someoneRecording && <div class="studio-banner rec" role="status"><span class="rec-dot" aria-hidden="true" /> {recorderName} is recording this session on their device.</div>}
      {s.inputLost.value && <div class="studio-banner danger" role="alert"><Icon name="alert" size={16} /> Your audio input disconnected. <Button size="sm" variant="secondary" onClick={() => s.reopenInput().catch((e) => toast.error(errorMessage(e)))}>Reconnect input</Button></div>}

      <aside class="studio-people" aria-label="Participants">
        <h2 class="panel-title">Musicians <span class="count">{musicians.length + (self.role !== 'spectator' ? 1 : 0)}</span></h2>
        <ul class="people">
          {self.role !== 'spectator' && <PersonRow peer={self} you />}
          {musicians.map((r) => <PersonRow key={r.peer.id} peer={r.peer} info={r} s={s} />)}
        </ul>
        {(listeners.length > 0 || self.role === 'spectator') && (
          <>
            <h2 class="panel-title">Listeners <span class="count">{listeners.length + (self.role === 'spectator' ? 1 : 0)}</span></h2>
            <ul class="people">
              {self.role === 'spectator' && <PersonRow peer={self} you />}
              {listeners.map((r) => <PersonRow key={r.peer.id} peer={r.peer} info={r} s={s} />)}
            </ul>
          </>
        )}
        <InviteBox s={s} />
      </aside>

      <section class="studio-work" aria-label="Session">
        {room.mode === 'interval' ? <IntervalView s={s} /> : <LiveOverview s={s} remotes={musicians} />}
      </section>

      <section class="studio-mixer" aria-label="Personal mixer">
        <div class="mixer-head">
          <h2 class="panel-title">Your mix</h2>
          <p class="mixer-note">Only you hear these settings.</p>
        </div>
        <div class="mixer-strips">
          {!s.isSpectator && <SelfStrip s={s} />}
          {musicians.map((r) => <RemoteStrip key={r.peer.id} s={s} info={r} />)}
          {musicians.length === 0 && <div class="mixer-empty">Channels appear here as musicians join. Share the invite link to bring your band in.</div>}
          <MasterStrip s={s} />
        </div>
      </section>

      {chatOpen.value && <Chat s={s} onClose={() => (chatOpen.value = false)} />}
      <ShortcutsDialog open={showKeys.value} onClose={() => (showKeys.value = false)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
function TransportBar(p: { s: JamSession; muted: boolean; onMute: () => void; perf: boolean; onPerf: () => void; chatOpen: boolean; onChat: () => void; onKeys: () => void }) {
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
  return (
    <div class="transport" role="toolbar" aria-label="Session controls">
      <a href="/home" class="transport-home" aria-label="Leave to dashboard" onClick={() => s.leave()}><Wordmark href="/home" /></a>
      <div class="transport-room">
        <span class="transport-name">{s.summary.value?.name}</span>
        <Badge tone={room.mode === 'live' ? 'accent' : 'neutral'}>{MODE_INFO[room.mode].short}</Badge>
        {room.locked && <Badge icon="lock">Locked</Badge>}
      </div>

      <div class="transport-group" aria-label="Tempo">
        <label class="tempo">
          <span class="sr-only">Tempo in BPM</span>
          <input class="tempo-input mono" inputMode="numeric" value={bpm.value} disabled={!mod}
            onInput={(e) => (bpm.value = (e.target as HTMLInputElement).value)} onBlur={commitBpm} onKeyDown={(e) => e.key === 'Enter' && commitBpm()} />
          <span class="tempo-unit">BPM</span>
        </label>
        <select class="sig-select mono" aria-label="Time signature" disabled={!mod} value={room.timeSig.join('/')}
          onChange={(e) => { const [a, b] = (e.target as HTMLSelectElement).value.split('/').map(Number); s.updateRoom({ timeSig: [a, b] }); }}>
          {['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8'].map((t) => <option value={t}>{t}</option>)}
        </select>
        <div class="beats" aria-hidden="true">
          {Array.from({ length: room.timeSig[0] }, (_, i) => <span class={'beat' + (i === beatInBar && room.metronome.running ? ' on' : '') + (i === 0 ? ' one' : '')} />)}
        </div>
        <IconButton icon="metronome" label={room.metronome.running ? 'Stop shared metronome (K)' : 'Start shared metronome (K)'} pressed={room.metronome.running} disabled={!mod} onClick={() => s.toggleMetronome()} />
      </div>

      <div class="transport-group">
        {!s.isSpectator && <IconButton icon="mute" label={p.muted ? 'Unmute your instrument (M)' : 'Mute your instrument (M)'} pressed={p.muted} tone="danger" onClick={p.onMute} />}
        <IconButton icon="record" label={recLocal ? 'Stop recording (R)' : 'Record stems on this device (R)'} pressed={recLocal} tone="danger" onClick={() => (recLocal ? s.stopRecording() : s.startRecording())} />
        {recLocal && <IconButton icon="marker" label="Add marker (B)" onClick={() => { s.addMarker('Marker'); toast('Marker added'); }} />}
        {mod && <IconButton icon={room.locked ? 'lock' : 'unlock'} label={room.locked ? 'Unlock room' : 'Lock room to new musicians'} pressed={room.locked} onClick={() => s.updateRoom({ locked: !room.locked })} />}
      </div>

      <div class="transport-group transport-end">
        <ConnectionPill s={s} />
        <IconButton icon="sliders" label={p.perf ? 'Exit performance mode (P)' : 'Performance mode (P)'} pressed={p.perf} onClick={p.onPerf} />
        <IconButton icon="chat" label={p.chatOpen ? 'Hide chat (C)' : 'Show chat (C)'} pressed={p.chatOpen} onClick={p.onChat} />
        <IconButton icon="info" label="Keyboard shortcuts (?)" onClick={p.onKeys} />
        <Button variant="danger" size="sm" icon="logout" onClick={async () => { await s.leave(); navigate('/home'); }}>Leave</Button>
      </div>
    </div>
  );
}

function ConnectionPill({ s }: { s: JamSession }) {
  const lats = [...s.remotes.value.values()].map((r) => r.estLatencyMs).filter((x): x is number => x !== null);
  const worst = lats.length ? Math.max(...lats) : null;
  return <LatencyBadge ms={worst} compact label="Worst path" />;
}

// ---------------------------------------------------------------------------
function PersonRow({ peer, info, you, s }: { peer: Peer; info?: RemoteInfo; you?: boolean; s?: JamSession }) {
  const menu = useSignal(false);
  const canMod = s?.isMod && !you;
  const st = info?.stats;
  return (
    <li class="person">
      <Avatar name={peer.name} color={peer.color} size="sm" />
      <div class="person-main">
        <span class="person-name">{peer.name}{you && <span class="you"> (you)</span>}</span>
        <span class="person-meta">
          {peer.instrument && <><Icon name={instrumentIcon(peer.instrument)} size={14} /> {label(peer.instrument)}</>}
          {peer.role === 'host' && <Badge tone="accent">Host</Badge>}
          {peer.role === 'mod' && <Badge>Mod</Badge>}
          {peer.muted && <Badge tone="warn">Muted</Badge>}
          {peer.ready && <Badge tone="ok" dot>Ready</Badge>}
        </span>
        {info && (
          <span class="person-net mono">
            {info.link === 'connected' ? <>
              {st?.relayed ? 'relayed' : 'direct'} · {st?.recvTransport === 'codec' ? 'low-latency' : 'WebRTC'}
              {st?.rttMs != null && <> · RTT {Math.round(st.rttMs)} ms</>}
            </> : info.link === 'failed' ? 'connection failed' : info.link === 'reconnecting' ? 'reconnecting…' : 'connecting…'}
          </span>
        )}
      </div>
      {info && <LatencyBadge ms={info.estLatencyMs} compact />}
      {canMod && (
        <div class="person-menu">
          <IconButton size="sm" icon="menu" label={`Moderate ${peer.name}`} pressed={menu.value} onClick={() => (menu.value = !menu.value)} />
          {menu.value && (
            <div class="menu-pop" role="menu" onClick={() => (menu.value = false)}>
              {peer.role === 'spectator'
                ? <button role="menuitem" onClick={() => s!.moderate('promote', peer.id)}>Invite to play</button>
                : <button role="menuitem" onClick={() => s!.moderate('spectate', peer.id)}>Move to listeners</button>}
              {s!.self.value?.role === 'host' && peer.role === 'musician' && <button role="menuitem" onClick={() => s!.moderate('promote', peer.id)}>Make moderator</button>}
              {s!.self.value?.role === 'host' && peer.role === 'mod' && <button role="menuitem" onClick={() => s!.moderate('demote', peer.id)}>Remove moderator</button>}
              <button role="menuitem" class="danger" onClick={() => s!.moderate('kick', peer.id)}>Remove from room</button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function InviteBox({ s }: { s: JamSession }) {
  const code = useSignal<string | null>(query.value.get('invite'));
  useEffect(() => {
    if (!code.value && s.isMod) {
      fetch(`/api/rooms/${encodeURIComponent(s.summary.value!.id)}/invite`, { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.inviteCode) code.value = d.inviteCode; }).catch(() => {});
    }
  }, []);
  if (!code.value) return null;
  const url = `${location.origin}/i/${code.value}`;
  const listenUrl = url + '?listen=1';
  return (
    <div class="invite-box">
      <span class="panel-title">Invite link</span>
      <div class="invite-row">
        <input class="mono" readOnly value={url} aria-label="Invite link" onFocus={(e) => (e.target as HTMLInputElement).select()} />
        <IconButton icon="copy" label="Copy invite link" onClick={() => navigator.clipboard.writeText(url).then(() => toast.success('Invite link copied'))} />
        {'share' in navigator && <IconButton icon="external" label="Share invite link" onClick={() => navigator.share({ title: s.summary.value?.name ?? 'Jam', text: 'Join my jam on Jamonline', url }).catch(() => {})} />}
      </div>
      <p class="invite-hint">Anyone with this link can join in one click, no account needed.</p>
      <span class="panel-title">Listen-only link</span>
      <div class="invite-row">
        <input class="mono" readOnly value={listenUrl} aria-label="Listen-only link" onFocus={(e) => (e.target as HTMLInputElement).select()} />
        <IconButton icon="copy" label="Copy listen-only link" onClick={() => navigator.clipboard.writeText(listenUrl).then(() => toast.success('Listen-only link copied'))} />
      </div>
      <p class="invite-hint">For an audience: they hear the jam without a microphone.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
function LiveOverview({ s, remotes }: { s: JamSession; remotes: RemoteInfo[] }) {
  const room = s.room.value!;
  const info = s.engine?.info();
  const localMs = info ? (info.baseLatencyMs ?? 0) + (info.outputLatencyMs ?? 0) : null;
  return (
    <div class="overview">
      <div class="overview-head">
        <h2 class="panel-title">Signal path</h2>
        <p class="muted">Estimated delay from each musician to your ears: network one-way + receive buffer + your output device. Their own capture delay is not visible to the browser, so real latency is a few ms higher. RTT is the network round trip, not audio latency.</p>
      </div>
      {remotes.length === 0 ? (
        <div class="overview-empty">
          <Icon name="users" size={28} />
          <p><strong>Waiting for musicians.</strong> Your input, monitoring and metronome already work, so check your level while you wait.</p>
        </div>
      ) : (
        <table class="path-table">
          <thead><tr><th scope="col">Musician</th><th scope="col">Est. latency</th><th scope="col">Network RTT</th><th scope="col">Jitter</th><th scope="col">Loss</th><th scope="col">Buffer</th><th scope="col">Route</th></tr></thead>
          <tbody>
            {remotes.map((r) => (
              <tr key={r.peer.id}>
                <th scope="row"><span class="dot" style={{ background: r.peer.color }} /> {r.peer.name}</th>
                <td><LatencyBadge ms={r.estLatencyMs} compact /></td>
                <td class="mono">{fmt(r.stats.rttMs)}</td>
                <td class="mono">{fmt(r.stats.jitterMs)}</td>
                <td class="mono">{r.stats.lossPct == null ? '–' : r.stats.lossPct.toFixed(1) + ' %'}</td>
                <td class="mono">{fmt(r.stats.jitterBufferMs)}</td>
                <td>{r.link !== 'connected' ? r.link : `${r.stats.relayed ? 'Relayed (TURN)' : 'Direct'} · ${r.stats.recvTransport === 'codec' ? 'low-latency' : 'WebRTC'}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p class="overview-foot mono">Your device: {info ? `${info.sampleRate / 1000} kHz · ${info.renderQuantumSize}-frame blocks · output path ≈ ${localMs?.toFixed(1)} ms` : '–'}{room.mode === 'studio' ? ' · Studio mode adds a small safety buffer' : ''}</p>
      {remotes.some((r) => (r.estLatencyMs ?? 0) > 50) && (
        <Alert tone="warn" title="High latency on at least one path">Tight rhythmic playing is hard above about 50 ms. Try wired Ethernet, close other uploads, or switch this room to Interval mode for distant musicians.</Alert>
      )}
    </div>
  );
}
const fmt = (v: number | null) => (v == null ? '–' : Math.round(v) + ' ms');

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
function useMeter(key: string, view: () => Float32Array | null) {
  const m = useMemo(() => watchMeter(key, view), [key]);
  useEffect(() => m.dispose, [m]);
  return m;
}

function StripShell(p: { name: string; color?: string; sub?: preact.ComponentChildren; children: preact.ComponentChildren; clip: boolean; class?: string }) {
  return (
    <div class={'strip' + (p.class ? ' ' + p.class : '')} style={p.color ? { '--strip-color': p.color } : undefined}>
      <div class="strip-head"><span class="strip-name" title={p.name}>{p.name}</span>{p.sub && <span class="strip-sub">{p.sub}</span>}</div>
      {p.children}
      <span class={'clip-lamp' + (p.clip ? ' on' : '')} role="status">{p.clip ? 'Clip' : ''}</span>
    </div>
  );
}

function SelfStrip({ s }: { s: JamSession }) {
  const prefs = s.prefs;
  const inMeter = useMeter('in', () => s.input?.meter.view ?? null);
  const monOn = useSignal(prefs.monitor);
  const lvl = useComputed(() => inMeter.db.value);
  return (
    <StripShell name="Your input" sub={prefs.channels === 2 ? 'stereo' : 'mono'} clip={inMeter.clip.value} class="strip-self">
      <div class="strip-body">
        <Meter db={lvl} />
        <Fader label="Input gain" value={prefs.gainDb} min={-24} max={24} defaultValue={0} onInput={(db) => s.input?.setGainDb(db)} onChange={(db) => { s.prefs = savePrefs({ gainDb: db }); }} />
      </div>
      <button class={'strip-btn' + (monOn.value ? ' on' : '')} aria-pressed={monOn.value}
        onClick={() => { monOn.value = !monOn.value; s.setMonitor(monOn.value); s.prefs = savePrefs({ monitor: monOn.value }); }}>
        Monitor {monOn.value ? 'on' : 'off'}
      </button>
      {monOn.value && <Fader label="Monitor level" value={prefs.monitorDb} height={90} scale={false} onInput={(db) => s.setMonitor(true, db)} onChange={(db) => { s.prefs = savePrefs({ monitorDb: db }); }} />}
    </StripShell>
  );
}

function RemoteStrip({ s, info }: { s: JamSession; info: RemoteInfo }) {
  const id = info.peer.id;
  const strip = s.strip(id);
  const m = useMeter('peer:' + id, () => s.strip(id)?.meter.view ?? null);
  const mute = useSignal(false);
  const solo = useSignal(false);
  if (!strip) return null;
  return (
    <StripShell name={info.peer.name} color={info.peer.color} sub={info.peer.instrument ? label(info.peer.instrument) : undefined} clip={m.clip.value}>
      <PanKnob label={`${info.peer.name} pan`} value={0} onInput={(v) => strip.setPan(v)} />
      <div class="strip-body">
        <Meter db={m.db} />
        <Fader label={`${info.peer.name} volume`} value={strip.getFaderDb()} onInput={(db) => strip.setFaderDb(db)} />
      </div>
      <div class="strip-ms">
        <IconButton size="sm" icon="mute" label={`Mute ${info.peer.name}`} pressed={mute.value} tone="danger" onClick={() => { mute.value = !mute.value; strip.setMute(mute.value); }} />
        <IconButton size="sm" icon="solo" label={`Solo ${info.peer.name}`} pressed={solo.value} tone="warn" onClick={() => { solo.value = !solo.value; strip.setSolo(solo.value); }} />
      </div>
      <span class="strip-lat mono">{info.estLatencyMs == null ? '– ms' : Math.round(info.estLatencyMs) + ' ms'}</span>
    </StripShell>
  );
}

function MasterStrip({ s }: { s: JamSession }) {
  const m = useMeter('master', () => s.engine?.masterMeter.view ?? null);
  return (
    <StripShell name="Master" clip={m.clip.value} class="strip-master">
      <div class="strip-body">
        <Meter db={m.db} />
        <Fader label="Master volume" value={0} onInput={(db) => s.mixer?.setMasterDb(db)} />
      </div>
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
  return (
    <aside class="studio-chat" aria-label="Chat">
      <div class="chat-head"><h2 class="panel-title">Chat</h2><IconButton size="sm" icon="close" label="Hide chat" onClick={onClose} /></div>
      <ol class="chat-list" ref={list} aria-live="polite">
        {lines.length === 0 && <li class="chat-empty">No messages yet.</li>}
        {lines.map((l) => <li key={l.id} class="chat-line"><span class="chat-name">{l.name}</span> <span class="chat-text">{l.text}</span></li>)}
      </ol>
      <form class="chat-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input aria-label="Message" maxLength={500} placeholder="Message the room" value={text.value} onInput={(e) => (text.value = (e.target as HTMLInputElement).value)} />
        <IconButton icon="arrow-right" label="Send message" type="submit" />
      </form>
    </aside>
  );
}

function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const keys: [string, string][] = [['M', 'Mute or unmute your instrument'], ['K', 'Start or stop shared metronome (host)'], ['R', 'Start or stop recording'], ['B', 'Add marker while recording'], ['P', 'Performance mode'], ['C', 'Show or hide chat'], ['?', 'This list']];
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts" size="sm">
      <dl class="keys">{keys.map(([k, d]) => <div><dt><kbd>{k}</kbd></dt><dd>{d}</dd></div>)}</dl>
    </Dialog>
  );
}


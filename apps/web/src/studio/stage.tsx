// Studio "stage": who is in the room and how each connection is doing, in plain words.
// Replaces the old participant column + signal-path table as the main view. The full numbers
// live in the Connection details dialog.
import { useEffect, useMemo, useRef } from 'preact/hooks';
import { useSignal } from '@preact/signals';
import { LIMITS, type Peer } from '@jam/protocol';
import { IconButton, Button } from '../ui/button.tsx';
import { Icon, instrumentIcon } from '../ui/icons.tsx';
import { Badge, LatencyBadge } from '../ui/badge.tsx';
import { Meter } from '../ui/slider-controls.tsx';
import { Avatar } from '../ui/avatar.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { Alert } from '../ui/empty-state.tsx';
import { toast } from '../ui/toast.tsx';
import { announce } from '../ui/announce.tsx';
import { label } from '../ui/format.ts';
import { query } from '../router.ts';
import { watchMeter } from './meters.ts';
import type { JamSession, RemoteInfo } from './session.ts';

export function useMeter(key: string, view: () => Float32Array | null) {
  const m = useMemo(() => watchMeter(key, view), [key]);
  useEffect(() => m.dispose, [m]);
  return m;
}

/** Plain-language connection state for one remote musician. */
export function linkText(info: RemoteInfo): string {
  switch (info.link) {
    case 'connected': return info.stats.relayed ? 'Connected through a relay' : 'Connected directly';
    case 'failed': return 'Could not connect';
    case 'reconnecting': return 'Reconnecting…';
    default: return 'Connecting…';
  }
}

// ---------------------------------------------------------------------------
export function Stage({ s, onInvite }: { s: JamSession; onInvite: () => void }) {
  const self = s.self.value!;
  const remotes = [...s.remotes.value.values()];
  const musicians = remotes.filter((r) => r.peer.role !== 'spectator');
  const listeners = remotes.filter((r) => r.peer.role === 'spectator');
  const selfPlays = self.role !== 'spectator';
  const count = musicians.length + (selfPlays ? 1 : 0);
  const cap = Math.min(LIMITS.meshMusicians, s.summary.value?.capacity ?? LIMITS.meshMusicians);
  return (
    <section class="stage" aria-labelledby="stage-title">
      <div class="stage-head">
        <h2 id="stage-title" class="panel-title">Musicians <span class="count">{count}</span></h2>
        <span class="stage-slots">{count >= cap ? 'All playing spots taken' : `${cap - count} of ${cap} playing spots open`}</span>
      </div>
      {!selfPlays && (
        <Alert tone="info" title="You are listening">You hear everyone, nobody hears you, and your microphone is not used.{s.isMod ? '' : ' The host can invite you to play.'}
          {typeof self.up === 'string' && <> To keep the musicians' connections light, the band reaches you as one stream passed along by other listeners, a moment later than the musicians hear each other.</>}
          {self.mix && <> Your browser mixes the band into the stream that the rest of the audience hears.</>}
        </Alert>
      )}
      <ul class="stage-grid">
        {selfPlays && <StageCard s={s} peer={self} you />}
        {musicians.map((r) => <StageCard key={r.peer.id} s={s} peer={r.peer} info={r} />)}
        {musicians.length === 0 && (
          <li class="stage-empty">
            <Icon name="user-plus" size={28} />
            <p><strong>Nobody else is here yet.</strong> Send the invite link to your bandmates. Meanwhile you can check your level in the mixer.</p>
            <Button variant="primary" icon="link" onClick={onInvite}>Invite people</Button>
          </li>
        )}
      </ul>
      <Audience s={s} listeners={listeners} selfListening={!selfPlays} />
    </section>
  );
}

function StageCard({ s, peer, info, you }: { s: JamSession; peer: Peer; info?: RemoteInfo; you?: boolean }) {
  const m = useMeter(you ? 'card:self' : 'card:' + peer.id, () => (you ? s.input?.meter.view : s.strip(peer.id)?.meter.view) ?? null);
  const me = s.self.value;
  // Listeners in the broadcast tree hear the band as one stream passed along by other listeners.
  const viaTree = !you && me?.role === 'spectator' && typeof me.up === 'string';
  const status = you
    ? (peer.muted ? 'Muted: others cannot hear you' : 'Live: others hear you')
    : viaTree ? 'Heard through the audience relay' : info ? linkText(info) : '';
  return (
    <li class={'stage-card' + (peer.muted ? ' is-muted' : '') + (info && info.link !== 'connected' ? ' is-pending' : '')}
      style={{ '--peer-color': peer.color }} data-peer={peer.name} data-latency-ms={info?.estLatencyMs ?? ''}>
      <div class="stage-card-top">
        <Avatar name={peer.name} color={peer.color} size="md" />
        <div class="stage-card-id">
          <h3 class="stage-name">{peer.name}{you && <span class="you"> (you)</span>}</h3>
          <span class="stage-sub">
            {peer.instrument ? <><Icon name={instrumentIcon(peer.instrument)} size={14} /> {label(peer.instrument)}</> : 'Instrument not set'}
          </span>
        </div>
        {!you && <ModMenu s={s} peer={peer} />}
      </div>
      <div class="stage-level">
        <span class="sr-only">Level meter</span>
        <Meter db={m.db} orientation="horizontal" thickness={6} />
      </div>
      <div class="stage-badges">
        {peer.role === 'host' && <Badge tone="accent">Host</Badge>}
        {peer.role === 'mod' && <Badge>Moderator</Badge>}
        {peer.muted && <Badge tone="warn" icon="mute">Muted</Badge>}
        {peer.ready && <Badge tone="ok" dot>Ready</Badge>}
        {peer.noRecord && <Badge icon="record">{you ? 'You asked not to be recorded' : 'Not recorded'}</Badge>}
        {you && m.clip.value && <Badge tone="danger" icon="alert">Too loud: lower your input gain</Badge>}
      </div>
      {you && (
        <label class="stage-optout">
          <input type="checkbox" checked={!!peer.noRecord} onChange={(e) => s.setNoRecord((e.target as HTMLInputElement).checked)} />
          Don't record me
        </label>
      )}
      <p class="stage-status">
        {!viaTree && info?.link === 'connected' && <LatencyBadge ms={info.estLatencyMs} label={`Delay from ${peer.name}`} />}
        <span class="card-route">{status}</span>
      </p>
    </li>
  );
}

function Audience({ s, listeners, selfListening }: { s: JamSession; listeners: RemoteInfo[]; selfListening: boolean }) {
  const n = listeners.length + (selfListening ? 1 : 0);
  if (n === 0) return null;
  return (
    <details class="audience" open={n <= 8}>
      <summary><h2 class="panel-title">Audience <span class="count audience-count">{n}</span></h2><Icon name="chevron-down" size={16} /></summary>
      <ul class="audience-list">
        {selfListening && <li class="audience-person"><Avatar name={s.self.value!.name} color={s.self.value!.color} size="xs" /> {s.self.value!.name} <span class="you">(you)</span></li>}
        {listeners.map((r) => (
          <li key={r.peer.id} class="audience-person">
            <Avatar name={r.peer.name} color={r.peer.color} size="xs" /> {r.peer.name}
            <ModMenu s={s} peer={r.peer} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Per-person moderation menu (host/mods only). Escape closes and returns focus to the button. */
function ModMenu({ s, peer }: { s: JamSession; peer: Peer }) {
  const open = useSignal(false);
  const wrap = useRef<HTMLDivElement>(null);
  const myRole = s.self.value?.role;
  useEffect(() => {
    if (!open.value) return;
    wrap.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus();
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) open.value = false; };
    addEventListener('pointerdown', away);
    return () => removeEventListener('pointerdown', away);
  }, [open.value]);
  if (!s.isMod || peer.role === 'host' || (myRole !== 'host' && peer.role === 'mod')) return null;
  const close = () => { open.value = false; wrap.current?.querySelector<HTMLButtonElement>('button')?.focus(); };
  const act = (a: 'kick' | 'promote' | 'demote' | 'spectate') => { s.moderate(a, peer.id); close(); };
  const onKey = (e: KeyboardEvent) => {
    const items = [...(wrap.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
  };
  return (
    <div class="person-menu" ref={wrap} onKeyDown={onKey}>
      <IconButton size="sm" icon="menu" label={`Options for ${peer.name}`} pressed={open.value} aria-haspopup="menu" aria-expanded={open.value} onClick={() => (open.value = !open.value)} />
      {open.value && (
        <div class="menu-pop" role="menu" aria-label={`Options for ${peer.name}`}>
          {peer.role === 'spectator'
            ? <button role="menuitem" onClick={() => act('promote')}>Invite to play</button>
            : <button role="menuitem" onClick={() => act('spectate')}>Move to audience</button>}
          {myRole === 'host' && peer.role === 'musician' && <button role="menuitem" onClick={() => act('promote')}>Make moderator</button>}
          {myRole === 'host' && peer.role === 'mod' && <button role="menuitem" onClick={() => act('demote')}>Remove moderator</button>}
          <button role="menuitem" class="danger" onClick={() => act('kick')}>Remove from room</button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
export function InviteDialog({ s, open, onClose }: { s: JamSession; open: boolean; onClose: () => void }) {
  const code = useSignal<string | null>(query.value.get('invite'));
  useEffect(() => {
    if (open && !code.value && s.isMod) {
      fetch(`/api/rooms/${encodeURIComponent(s.summary.value!.id)}/invite`, { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.inviteCode) code.value = d.inviteCode; }).catch(() => {});
    }
  }, [open]);
  const url = code.value ? `${location.origin}/i/${code.value}` : null;
  return (
    <Dialog open={open} onClose={onClose} title="Invite people" description="Anyone with a link joins in one click. No account needed." size="md">
      {!url ? <p>Ask the host for the invite link.</p> : (
        <div class="invite-dialog">
          <InviteLink title="To play" hint={`Joins as a musician while one of the ${LIMITS.meshMusicians} playing spots is free, otherwise as a listener.`} url={url} roomName={s.summary.value?.name} />
          <InviteLink title="To listen" hint="For an audience: they hear the jam, no microphone needed." url={url + '?listen=1'} roomName={s.summary.value?.name} />
        </div>
      )}
    </Dialog>
  );
}

function InviteLink({ title, hint, url, roomName }: { title: string; hint: string; url: string; roomName?: string }) {
  const id = 'inv-' + title.replace(/\W/g, '').toLowerCase();
  const copy = () => navigator.clipboard.writeText(url).then(() => { toast.success(`${title} link copied`); announce(`${title} link copied`); }, () => toast.error('Could not copy. Select the link and copy it yourself.'));
  return (
    <div class="invite-link">
      <label class="invite-label" for={id}>{title}</label>
      <p class="invite-hint" id={id + '-h'}>{hint}</p>
      <div class="invite-row">
        <input id={id} class="mono" readOnly value={url} aria-describedby={id + '-h'} onFocus={(e) => (e.target as HTMLInputElement).select()} />
        <Button variant="secondary" icon="copy" onClick={copy}>Copy</Button>
        {'share' in navigator && <Button variant="ghost" icon="external" onClick={() => navigator.share({ title: roomName ?? 'Jam', text: 'Join my jam on Jamonline', url }).catch(() => {})}>Share</Button>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
export function ConnectionDetails({ s, open, onClose }: { s: JamSession; open: boolean; onClose: () => void }) {
  if (!open) return <Dialog open={false} onClose={onClose} title="Connection details">{null}</Dialog>;
  const room = s.room.value!;
  // Every connection we actually have: musicians, plus our parent/children in the audience relay.
  const remotes = [...s.remotes.value.values()].filter((r) => s.link(r.peer.id));
  const info = s.engine?.info();
  const localMs = info ? (info.baseLatencyMs ?? 0) + (info.outputLatencyMs ?? 0) : null;
  return (
    <Dialog open={open} onClose={onClose} title="Connection details" size="lg"
      description="Delay is how late you hear each musician: network one way, plus the receive buffer, plus your own output device. Lower is better; under 20 ms feels like a shared room.">
      {remotes.length === 0 ? <p>No connections yet.</p> : (
        <div class="table-scroll" role="region" aria-label="Connection numbers per musician" tabIndex={0}>
          <table class="path-table">
            <caption class="sr-only">Connection numbers per musician</caption>
            <thead><tr><th scope="col">Musician</th><th scope="col">Delay</th><th scope="col"><abbr title="Round trip time on the network, not audio delay">Round trip</abbr></th><th scope="col"><abbr title="How much packet arrival times vary">Jitter</abbr></th><th scope="col">Lost packets</th><th scope="col">Buffer</th><th scope="col">Route</th></tr></thead>
            <tbody>
              {remotes.map((r) => (
                <tr key={r.peer.id}>
                  <th scope="row"><span class="dot" style={{ background: r.peer.color }} aria-hidden="true" /> {r.peer.name}{r.peer.role === 'spectator' && <span class="you"> (listener)</span>}</th>
                  <td><LatencyBadge ms={r.estLatencyMs} compact /></td>
                  <td class="mono">{fmt(r.stats.rttMs)}</td>
                  <td class="mono">{fmt(r.stats.jitterMs)}</td>
                  <td class="mono">{r.stats.lossPct == null ? '–' : r.stats.lossPct.toFixed(1) + ' %'}</td>
                  <td class="mono">{fmt(r.stats.jitterBufferMs)}</td>
                  <td>{r.link !== 'connected' ? linkText(r) : `${r.stats.relayed ? 'Relayed (TURN)' : 'Direct'} · ${r.stats.recvTransport === 'codec' ? 'low-latency' : 'WebRTC'}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p class="overview-foot mono">Your device: {info ? `${info.sampleRate / 1000} kHz · ${info.renderQuantumSize}-frame blocks · output path ≈ ${localMs?.toFixed(1)} ms` : '–'}{room.mode === 'studio' ? ' · Studio mode adds a small safety buffer' : ''}{s.lowPower ? ' · Low power: 10 ms mono frames' : ''}</p>
      {remotes.some((r) => (r.estLatencyMs ?? 0) > 50) && (
        <Alert tone="warn" title="High delay on at least one connection">Tight rhythmic playing is hard above about 50 ms. Try wired Ethernet, close other uploads, or switch this room to Interval mode for distant musicians.</Alert>
      )}
    </Dialog>
  );
}
const fmt = (v: number | null) => (v == null ? '–' : Math.round(v) + ' ms');

// ---------------------------------------------------------------------------
/** Announces joins, leaves, role changes, metronome and recording changes to screen readers. */
export function useAnnouncements(s: JamSession) {
  const prev = useRef<Map<string, Peer> | null>(null);
  const remotes = s.remotes.value;
  useEffect(() => {
    const before = prev.current;
    const now = new Map([...remotes.values()].map((r) => [r.peer.id, r.peer]));
    prev.current = now;
    if (!before) return;
    const msgs: string[] = [];
    for (const [id, p] of now) {
      const old = before.get(id);
      if (!old) msgs.push(`${p.name} joined ${p.role === 'spectator' ? 'the audience' : 'as a musician'}`);
      else if (old.role !== p.role) msgs.push(p.role === 'spectator' ? `${p.name} moved to the audience` : old.role === 'spectator' ? `${p.name} is now playing` : p.role === 'host' ? `${p.name} is now the host` : `${p.name} is now ${p.role === 'mod' ? 'a moderator' : 'a musician'}`);
    }
    for (const [id, p] of before) if (!now.has(id)) msgs.push(`${p.name} left`);
    if (msgs.length) announce(msgs.join('. '));
  }, [remotes]);

  const room = s.room.value;
  const metro = room?.metronome.running;
  const rec = room?.recording.active;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (room) announce(metro ? `Metronome started, ${room.bpm} BPM` : 'Metronome stopped');
  }, [metro]);
  const firstRec = useRef(true);
  useEffect(() => {
    if (firstRec.current) { firstRec.current = false; return; }
    announce(rec ? 'Recording started' : 'Recording stopped');
  }, [rec]);
  const role = s.self.value?.role;
  const firstRole = useRef(true);
  useEffect(() => {
    if (firstRole.current) { firstRole.current = false; return; }
    announce(role === 'spectator' ? 'You are now in the audience' : role === 'host' ? 'You are now the host' : role === 'mod' ? 'You are now a moderator' : 'You can now play');
  }, [role]);
}

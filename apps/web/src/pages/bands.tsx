import { useState } from 'preact/hooks';
import { LIMITS } from '@jam/protocol';
import { api, type Band, type Rehearsal } from '../api.ts';
import { AppShell, PageHeader } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Avatar } from '../ui/avatar.tsx';
import { Badge } from '../ui/badge.tsx';
import { Field, Input, Select, Textarea } from '../ui/field.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { EmptyState, ErrorState, Skeleton } from '../ui/empty-state.tsx';
import { toast } from '../ui/toast.tsx';
import { dateTimeFmt, errorMessage } from '../ui/format.ts';
import { useAsync, useRequireAuth, useTitle } from '../ui/use-async.ts';

const DURATIONS = [30, 45, 60, 90, 120, 180].map((m) => ({ value: String(m), label: m < 60 ? `${m} min` : `${m / 60} h`.replace('.5 h', ' h 30 min') }));

function pad(n: number) { return String(n).padStart(2, '0'); }
function defaultSlot() {
  const d = new Date(Date.now() + 24 * 3600_000);
  d.setMinutes(0, 0, 0);
  d.setHours(19);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: '19:00' };
}

export default function Bands(_: { params: Record<string, string> }) {
  const user = useRequireAuth();
  useTitle('Bands');
  const bands = useAsync(() => api.bands().then((r) => r.bands), [], !!user);
  const rehearsals = useAsync(() => api.rehearsals().then((r) => r.rehearsals), [], !!user);
  const [creating, setCreating] = useState(false);
  const [scheduleFor, setScheduleFor] = useState<Band | null>(null);

  if (!user) return <AppShell><div class="page-loading" aria-busy="true" /></AppShell>;
  const list = bands.data ?? [];
  const upcoming = (rehearsals.data ?? []).filter((r) => r.startsAt + r.durationMin * 60_000 > Date.now()).sort((a, b) => a.startsAt - b.startsAt);

  return (
    <AppShell>
      <PageHeader
        title="Bands"
        description="Keep a regular line-up together: add members by username and schedule rehearsals."
        actions={<Button variant="primary" icon="plus" onClick={() => setCreating(true)}>New band</Button>}
      />
      <div class="split">
        <section aria-label="Your bands" aria-busy={bands.loading}>
          {bands.loading && !bands.data ? <Skeleton rows={2} height={160} />
            : bands.error ? <ErrorState error={bands.error} what="your bands" onRetry={bands.reload} />
            : !list.length ? (
              <EmptyState icon="band" title="You're not in a band yet" actions={<Button variant="primary" icon="plus" onClick={() => setCreating(true)}>Create a band</Button>}>
                <p>A band is a saved group of players. Members can see its rehearsal schedule and join rehearsal rooms in one click.</p>
              </EmptyState>
            ) : (
              <div class="stack gap-4">
                {list.map((b) => (
                  <BandCard key={b.id} band={b} isOwner={b.members.some((m) => m.user.id === user.id && m.role === 'owner')} onSchedule={() => setScheduleFor(b)} onChanged={bands.reload} />
                ))}
              </div>
            )}
        </section>

        <aside class="panel" aria-labelledby="up-title" style={{ alignSelf: 'start' }}>
          <div class="panel-head"><h2 id="up-title">Upcoming rehearsals</h2></div>
          {rehearsals.loading && !rehearsals.data ? <div class="panel-body"><Skeleton rows={2} height={40} /></div>
            : rehearsals.error ? <div class="panel-body"><ErrorState compact error={rehearsals.error} what="rehearsals" onRetry={rehearsals.reload} /></div>
            : !upcoming.length ? <div class="panel-body"><p class="text-sm muted">Nothing scheduled. Use "Schedule rehearsal" on a band.</p></div>
            : (
              <ul class="plain list">
                {upcoming.map((r) => <RehearsalRow key={r.id} r={r} band={list.find((b) => b.id === r.bandId)} />)}
              </ul>
            )}
        </aside>
      </div>

      <CreateBandDialog open={creating} onClose={() => setCreating(false)} onCreated={(b) => { bands.set([...(bands.data ?? []), b]); setCreating(false); }} />
      <ScheduleDialog band={scheduleFor} onClose={() => setScheduleFor(null)} onCreated={(r) => { rehearsals.set([...(rehearsals.data ?? []), r]); setScheduleFor(null); }} />
    </AppShell>
  );
}

function RehearsalRow({ r, band }: { r: Rehearsal; band?: Band }) {
  return (
    <li class="list-row" style={{ alignItems: 'flex-start' }}>
      <div class="grow stack gap-1">
        <strong>{r.title}</strong>
        <span class="text-sm muted">{dateTimeFmt.format(r.startsAt)} · {r.durationMin} min</span>
        {band && <span class="text-xs subtle">{band.name}</span>}
      </div>
      {r.roomId && <Button size="sm" href={'/r/' + encodeURIComponent(r.roomId)}>Open room</Button>}
    </li>
  );
}

function BandCard({ band, isOwner, onSchedule, onChanged }: { band: Band; isOwner: boolean; onSchedule: () => void; onChanged: () => void }) {
  const [handle, setHandle] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fid = 'add-' + band.id;
  const add = async (e: Event) => {
    e.preventDefault();
    const h = handle.trim().replace(/^@/, '').toLowerCase();
    if (!LIMITS.handle.re.test(h) || h.length < LIMITS.handle.min) { setErr('Enter a valid username.'); document.getElementById(fid)?.focus(); return; }
    setErr(null);
    setBusy(true);
    try { await api.inviteToBand(band.id, h); setHandle(''); toast.success(`Invited @${h} to ${band.name}.`); onChanged(); }
    catch (x) { setErr(errorMessage(x)); }
    finally { setBusy(false); }
  };
  return (
    <article class="panel band-card" aria-labelledby={'band-' + band.id}>
      <div class="panel-head">
        <div class="stack gap-1" style={{ minWidth: 0 }}>
          <h2 id={'band-' + band.id} style={{ fontSize: 'var(--fs-lg)' }}>{band.name}</h2>
          {band.description && <p class="text-sm muted">{band.description}</p>}
        </div>
        <Button size="sm" icon="calendar" onClick={onSchedule}>Schedule rehearsal</Button>
      </div>
      <div class="panel-body stack gap-4">
        <div>
          <h3 class="caps" style={{ marginBottom: 'var(--s-1)' }}>Members ({band.members.length})</h3>
          <ul class="plain band-members">
            {band.members.map((m) => (
              <li key={m.user.id}>
                <Avatar name={m.user.displayName} seed={m.user.id} size="sm" />
                <a href={'/u/' + m.user.handle} class="truncate">{m.user.displayName}</a>
                <span class="subtle">@{m.user.handle}</span>
                {m.role === 'owner' && <Badge>Owner</Badge>}
              </li>
            ))}
          </ul>
        </div>
        {isOwner && (
          <form class="inline-form" onSubmit={add} noValidate>
            <Field id={fid} label="Add member by username" error={err}>
              <Input size="sm" value={handle} placeholder="username" autocapitalize="none" spellcheck={false} onInput={(e) => setHandle(e.currentTarget.value)} />
            </Field>
            <Button type="submit" size="sm" icon="user-plus" loading={busy} style={{ marginTop: '25px' }}>Add</Button>
          </form>
        )}
      </div>
    </article>
  );
}

function CreateBandDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (b: Band) => void }) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (name.trim().length < 2) { setErr('Give the band a name (at least 2 characters).'); return; }
    setBusy(true);
    try { const { band } = await api.createBand({ name: name.trim(), description: desc.trim() }); setName(''); setDesc(''); setErr(null); onCreated(band); toast.success('Band created.'); }
    catch (x) { setErr(errorMessage(x)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title="New band" description="You'll be the owner and can add members afterwards."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="band-form" loading={busy}>Create band</Button></>}>
      <form id="band-form" class="stack gap-4" onSubmit={submit} noValidate>
        <Field label="Band name" error={err}><Input value={name} maxLength={60} autofocus onInput={(e) => setName(e.currentTarget.value)} /></Field>
        <Field label="Description" optional><Textarea rows={3} value={desc} maxLength={280} onInput={(e) => setDesc(e.currentTarget.value)} /></Field>
      </form>
    </Dialog>
  );
}

function ScheduleDialog({ band, onClose, onCreated }: { band: Band | null; onClose: () => void; onCreated: (r: Rehearsal) => void }) {
  const [slot, setSlot] = useState(defaultSlot);
  const [title, setTitle] = useState('Rehearsal');
  const [dur, setDur] = useState('90');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const submit = async (e: Event) => {
    e.preventDefault();
    const startsAt = new Date(`${slot.date}T${slot.time}`).getTime();
    if (!Number.isFinite(startsAt)) { setErr('Pick a valid date and time.'); return; }
    if (startsAt < Date.now()) { setErr('Pick a time in the future.'); return; }
    setErr(null);
    setBusy(true);
    try {
      const { rehearsal } = await api.scheduleRehearsal({ bandId: band!.id, title: title.trim() || 'Rehearsal', startsAt, durationMin: Number(dur) });
      onCreated(rehearsal);
      toast.success('Rehearsal scheduled.');
    } catch (x) { setErr(errorMessage(x)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={!!band} onClose={onClose} title="Schedule rehearsal" description={band ? `For ${band.name}. Times are in your time zone (${tz}).` : undefined}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="reh-form" loading={busy} icon="calendar">Schedule</Button></>}>
      <form id="reh-form" class="stack gap-4" onSubmit={submit} noValidate>
        <Field label="Title"><Input value={title} maxLength={80} onInput={(e) => setTitle(e.currentTarget.value)} /></Field>
        <div class="form-grid">
          <Field label="Date" error={err}><Input type="date" value={slot.date} required onInput={(e) => setSlot({ ...slot, date: e.currentTarget.value })} /></Field>
          <Field label="Start time"><Input type="time" value={slot.time} step={900} required onInput={(e) => setSlot({ ...slot, time: e.currentTarget.value })} /></Field>
          <Field label="Duration"><Select value={dur} options={DURATIONS} onChange={(e) => setDur(e.currentTarget.value)} /></Field>
        </div>
      </form>
    </Dialog>
  );
}

import { useState } from 'preact/hooks';
import { GENRES, LIMITS, REGIONS, type CreateRoomRequest, type SessionMode } from '@jam/protocol';
import { api } from '../api.ts';
import { navigate } from '../router.ts';
import { AppShell, PageHeader } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Icon, type IconName } from '../ui/icons.tsx';
import { Field, Input, Select, Switch, Textarea } from '../ui/field.tsx';
import { Alert } from '../ui/empty-state.tsx';
import { errorMessage, label, LANGUAGES, MODE_INFO, REGION_LABEL, SKILL_LABEL } from '../ui/format.ts';
import { useRequireAuth, useTitle } from '../ui/use-async.ts';

const MODES: { id: SessionMode; icon: IconName; detail: string }[] = [
  { id: 'live', icon: 'users', detail: 'Lowest overhead. Nothing is recorded.' },
  { id: 'studio', icon: 'record', detail: 'Each player\'s audio is recorded locally at full quality; anyone can download the stems after.' },
  { id: 'interval', icon: 'clock', detail: 'You choose the loop length below.' },
];
const TIME_SIGS: [number, number][] = [[4, 4], [3, 4], [2, 4], [5, 4], [6, 8], [7, 8], [12, 8]];
const INTERVAL_BARS = [2, 4, 8, 16];

type Errs = Partial<Record<'name' | 'description' | 'password' | 'capacity' | 'bpm', string>>;

export default function CreateRoom(_: { params: Record<string, string> }) {
  const user = useRequireAuth();
  useTitle('Create room');
  const [f, setF] = useState({
    name: '', description: '', mode: 'live' as SessionMode, isPrivate: false, usePassword: false, password: '',
    capacity: 5, genre: '', skill: '', language: '', region: user?.region ?? '', bpm: 100, timeSig: '4/4', intervalBars: 4,
  });
  const [errs, setErrs] = useState<Errs>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((o) => ({ ...o, [k]: v }));

  const validate = (): Errs => {
    const e: Errs = {};
    const n = f.name.trim();
    if (n.length < LIMITS.roomName.min) e.name = `Use at least ${LIMITS.roomName.min} characters.`;
    else if (n.length > LIMITS.roomName.max) e.name = `Use at most ${LIMITS.roomName.max} characters.`;
    if (f.description.length > LIMITS.roomDesc.max) e.description = `Keep it under ${LIMITS.roomDesc.max} characters.`;
    if (f.usePassword && f.password.length < 4) e.password = 'Use at least 4 characters, or turn the password off.';
    if (!(f.capacity >= LIMITS.capacity.min && f.capacity <= LIMITS.capacity.max)) e.capacity = `Choose ${LIMITS.capacity.min}-${LIMITS.capacity.max}.`;
    if (!(f.bpm >= LIMITS.bpm.min && f.bpm <= LIMITS.bpm.max)) e.bpm = `Choose ${LIMITS.bpm.min}-${LIMITS.bpm.max} BPM.`;
    return e;
  };

  const submit = async (ev: Event) => {
    ev.preventDefault();
    const e = validate();
    setErrs(e);
    setFormError(null);
    const first = Object.keys(e)[0];
    if (first) { document.getElementById('cr-' + first)?.focus(); return; }
    const [a, b] = f.timeSig.split('/').map(Number) as [number, number];
    const body: CreateRoomRequest = {
      name: f.name.trim(),
      description: f.description.trim() || undefined,
      mode: f.mode,
      visibility: f.isPrivate ? 'private' : 'public',
      password: f.usePassword ? f.password : undefined,
      capacity: f.capacity,
      genre: (f.genre || null) as CreateRoomRequest['genre'],
      skill: (f.skill || null) as CreateRoomRequest['skill'],
      language: f.language || null,
      region: (f.region || null) as CreateRoomRequest['region'],
      bpm: f.bpm,
      timeSig: [a, b],
      intervalBars: f.mode === 'interval' ? f.intervalBars : undefined,
    };
    setBusy(true);
    try {
      const res = await api.createRoom(body);
      navigate(`/r/${encodeURIComponent(res.room.id)}?invite=${encodeURIComponent(res.inviteCode)}`);
    } catch (err) {
      setFormError(errorMessage(err));
      setBusy(false);
    }
  };

  if (!user) return <AppShell><div class="page-loading" aria-busy="true" /></AppShell>;
  const spectators = Math.max(0, f.capacity - LIMITS.meshMusicians);

  return (
    <AppShell width="narrow">
      <PageHeader title="Create a room" description="You'll be the host. After creating it you get an invite link to share." />
      <form class="stack gap-4" onSubmit={submit} noValidate>
        {formError && <Alert tone="danger" live title="Couldn't create the room">{formError}</Alert>}

        <section class="panel form-section" aria-labelledby="sec-basics">
          <header><h2 id="sec-basics">Basics</h2></header>
          <Field id="cr-name" label="Room name" error={errs.name} aside={`${f.name.length}/${LIMITS.roomName.max}`}>
            <Input value={f.name} maxLength={LIMITS.roomName.max} required onInput={(e) => set('name', e.currentTarget.value)} placeholder="e.g. Tuesday blues, slow shuffle" />
          </Field>
          <Field id="cr-description" label="Description" optional error={errs.description} aside={`${f.description.length}/${LIMITS.roomDesc.max}`} hint="What you want to play, key, song list, house rules.">
            <Textarea value={f.description} maxLength={LIMITS.roomDesc.max} rows={3} onInput={(e) => set('description', e.currentTarget.value)} />
          </Field>
        </section>

        <section class="panel form-section" aria-labelledby="sec-mode">
          <header>
            <h2 id="sec-mode">Session mode</h2>
            <p>This can't be changed once the room is open.</p>
          </header>
          <div class="choice-grid" role="radiogroup" aria-labelledby="sec-mode">
            {MODES.map((m) => (
              <label class="choice" key={m.id}>
                <input type="radio" name="mode" value={m.id} checked={f.mode === m.id} onChange={() => set('mode', m.id)} />
                <span class="choice-title"><Icon name={m.icon} size={18} />{MODE_INFO[m.id].label}<span class="choice-check" aria-hidden="true" /></span>
                <span class="choice-desc">{MODE_INFO[m.id].summary}</span>
                <span class="choice-desc subtle">{m.detail}</span>
              </label>
            ))}
          </div>
          {f.mode === 'interval' && (
            <Field label="Loop length" hint="Everyone hears the others delayed by exactly this many bars.">
              <Select value={String(f.intervalBars)} options={INTERVAL_BARS.map((b) => ({ value: String(b), label: `${b} bars` }))} onChange={(e) => set('intervalBars', Number(e.currentTarget.value))} />
            </Field>
          )}
        </section>

        <section class="panel form-section" aria-labelledby="sec-music">
          <header><h2 id="sec-music">Music</h2></header>
          <div class="form-grid">
            <Field id="cr-bpm" label="Tempo (BPM)" error={errs.bpm}>
              <Input type="number" inputMode="numeric" min={LIMITS.bpm.min} max={LIMITS.bpm.max} value={f.bpm} class="tnum" onInput={(e) => set('bpm', Number(e.currentTarget.value))} />
            </Field>
            <Field label="Time signature">
              <Select value={f.timeSig} options={TIME_SIGS.map(([a, b]) => ({ value: `${a}/${b}`, label: `${a}/${b}` }))} onChange={(e) => set('timeSig', e.currentTarget.value)} />
            </Field>
            <Field label="Genre" optional>
              <Select value={f.genre} placeholder="Any" options={GENRES.map((g) => ({ value: g, label: label(g) }))} onChange={(e) => set('genre', e.currentTarget.value)} />
            </Field>
            <Field label="Level" optional>
              <Select value={f.skill} placeholder="Any" options={Object.entries(SKILL_LABEL).map(([value, l]) => ({ value, label: l }))} onChange={(e) => set('skill', e.currentTarget.value)} />
            </Field>
          </div>
        </section>

        <section class="panel form-section" aria-labelledby="sec-access">
          <header><h2 id="sec-access">Players and access</h2></header>
          <div class="form-grid">
            <Field
              id="cr-capacity" label="Capacity" error={errs.capacity}
              hint={spectators ? `Up to ${LIMITS.meshMusicians} can play; the other ${spectators} listen as spectators.` : `Up to ${LIMITS.meshMusicians} players can play at once.`}
            >
              <Input type="number" inputMode="numeric" min={LIMITS.capacity.min} max={LIMITS.capacity.max} value={f.capacity} class="tnum" onInput={(e) => set('capacity', Number(e.currentTarget.value))} />
            </Field>
            <Field label="Region" optional hint="Helps nearby players find the room.">
              <Select value={f.region} placeholder="Any region" options={REGIONS.map((r) => ({ value: r, label: REGION_LABEL[r] }))} onChange={(e) => set('region', e.currentTarget.value)} />
            </Field>
            <Field label="Language" optional>
              <Select value={f.language} placeholder="Any" options={LANGUAGES.map(([value, l]) => ({ value, label: l }))} onChange={(e) => set('language', e.currentTarget.value)} />
            </Field>
          </div>
          <Switch
            label="Private room"
            hint="Hidden from the room list. Only people with the invite link can find it."
            checked={f.isPrivate}
            onChange={(v) => set('isPrivate', v)}
          />
          <Switch
            label="Require a password"
            hint="Players must enter it to join, even with the invite link."
            checked={f.usePassword}
            onChange={(v) => set('usePassword', v)}
          />
          {f.usePassword && (
            <Field id="cr-password" label="Room password" error={errs.password} hint="Share it separately from the invite link.">
              <Input type="text" autocomplete="off" spellcheck={false} value={f.password} maxLength={64} onInput={(e) => set('password', e.currentTarget.value)} />
            </Field>
          )}
        </section>

        <div class="form-actions">
          <Button href="/rooms" variant="ghost" size="lg">Cancel</Button>
          <Button type="submit" variant="primary" size="lg" loading={busy} iconEnd="arrow-right">Create room</Button>
        </div>
      </form>
    </AppShell>
  );
}

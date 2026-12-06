import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { GENRES, INSTRUMENTS, LIMITS, REGIONS, type PublicUser, type SelfUser } from '@jam/protocol';
import { api, HttpError } from '../api.ts';
import { me, meLoaded } from '../session.ts';
import { AppShell } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Icon, instrumentIcon } from '../ui/icons.tsx';
import { Avatar } from '../ui/avatar.tsx';
import { Badge } from '../ui/badge.tsx';
import { Field, Input, Select, Switch, Textarea } from '../ui/field.tsx';
import { Tabs } from '../ui/tabs.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { EmptyState, ErrorState, Skeleton } from '../ui/empty-state.tsx';
import { toast } from '../ui/toast.tsx';
import { dateFmt, errorMessage, label, REGION_LABEL, SKILL_LABEL } from '../ui/format.ts';
import { useAsync, useTitle } from '../ui/use-async.ts';

export default function Profile({ params }: { params: Record<string, string> }) {
  const handle = params.handle.toLowerCase();
  const self = me.value;
  const isMe = !!self && self.handle === handle;
  useTitle(isMe ? 'Your profile' : '@' + handle);
  const res = useAsync(() => api.user(handle).then((r) => r.user), [handle], meLoaded.value && !isMe);
  const [tab, setTab] = useState('edit');

  if (!meLoaded.value) return <AppShell><div class="page-loading" aria-busy="true" /></AppShell>;

  if (isMe) {
    return (
      <AppShell width="narrow">
        <ProfileHeader user={self} />
        <Tabs label="Profile" value={tab} onChange={setTab} items={[{ id: 'edit', label: 'Edit profile', icon: 'edit' }, { id: 'preview', label: 'Public view', icon: 'user' }]}>
          {tab === 'edit' ? <EditProfile user={self} /> : <ProfileBody user={self} />}
        </Tabs>
      </AppShell>
    );
  }

  return (
    <AppShell width="narrow">
      {res.loading && !res.data ? <Skeleton rows={3} height={80} />
        : res.error ? (
          res.error instanceof HttpError && res.error.status === 404
            ? <EmptyState icon="user" title="No one here by that name" actions={<Button href="/radar">Find musicians</Button>}><p>There's no profile for @{handle}. It may have been renamed or deleted.</p></EmptyState>
            : <ErrorState error={res.error} what="this profile" onRetry={res.reload} />
        ) : res.data && (
          <>
            <ProfileHeader user={res.data} actions={self ? <OtherActions user={res.data} /> : <Button href={'/login?next=' + encodeURIComponent('/u/' + handle)}>Log in to connect</Button>} />
            <ProfileBody user={res.data} />
          </>
        )}
    </AppShell>
  );
}

function ProfileHeader({ user, actions }: { user: PublicUser; actions?: ComponentChildren }) {
  return (
    <header class="profile-head">
      <Avatar name={user.displayName} seed={user.id} size="xl" />
      <div class="stack gap-2 grow">
        <h1>{user.displayName}</h1>
        <div class="cluster gap-3 text-sm muted">
          <span>@{user.handle}</span>
          {user.region && <span class="row gap-1"><Icon name="globe" size={16} />{REGION_LABEL[user.region]}</span>}
          {user.skill && <span>{SKILL_LABEL[user.skill]}</span>}
          <span class="subtle">Joined {dateFmt.format(user.createdAt)}</span>
        </div>
        {user.lookingForBand && <span><Badge tone="accent" dot>Looking for a band</Badge></span>}
      </div>
      {actions && <div class="cluster">{actions}</div>}
    </header>
  );
}

function ProfileBody({ user }: { user: PublicUser }) {
  const blocks: [string, string][] = [['About', user.bio], ['Influences', user.influences], ['Equipment', user.equipment], ['Availability', user.availability]];
  const hasAny = user.instruments.length || user.genres.length || blocks.some(([, v]) => v);
  if (!hasAny) return <EmptyState compact icon="user" title="Nothing here yet"><p>This musician hasn't filled in their profile.</p></EmptyState>;
  return (
    <div class="stack gap-4">
      {(user.instruments.length > 0 || user.genres.length > 0) && (
        <section class="panel panel-pad stack gap-4">
          {user.instruments.length > 0 && (
            <div class="stack gap-2"><h2 class="caps">Plays</h2>
              <div class="chip-group">{user.instruments.map((i) => <Badge key={i} icon={instrumentIcon(i)}>{label(i)}</Badge>)}</div>
            </div>
          )}
          {user.genres.length > 0 && (
            <div class="stack gap-2"><h2 class="caps">Genres</h2>
              <div class="chip-group">{user.genres.map((g) => <Badge key={g} outline>{label(g)}</Badge>)}</div>
            </div>
          )}
        </section>
      )}
      {blocks.filter(([, v]) => v).map(([k, v]) => (
        <section key={k} class="panel panel-pad stack gap-2">
          <h2 class="caps">{k}</h2>
          <p class="prose-block">{v}</p>
        </section>
      ))}
    </div>
  );
}

function OtherActions({ user }: { user: PublicUser }) {
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<null | 'report' | 'block'>(null);
  const [reason, setReason] = useState('');
  const add = async () => {
    setBusy(true);
    try { await api.addFriend(user.handle); setSent(true); toast.success('Friend request sent.'); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const confirm = async () => {
    setBusy(true);
    try {
      if (dialog === 'block') { await api.block(user.id); toast.success(`${user.displayName} is blocked.`); }
      else { await api.report({ userId: user.id, reason: reason.trim() }); toast.success('Report sent. Thank you.'); setReason(''); }
      setDialog(null);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <>
      <Button variant={sent ? 'ghost' : 'primary'} icon={sent ? 'check' : 'user-plus'} disabled={sent} loading={busy && !dialog} onClick={add}>
        {sent ? 'Request sent' : 'Add friend'}
      </Button>
      <Button variant="ghost" onClick={() => setDialog('block')}>Block</Button>
      <Button variant="ghost" onClick={() => setDialog('report')}>Report</Button>
      <Dialog
        open={dialog !== null}
        onClose={() => setDialog(null)}
        size="sm"
        title={dialog === 'block' ? `Block ${user.displayName}?` : `Report ${user.displayName}`}
        description={dialog === 'block'
          ? "You won't be matched or put in rooms with them. They aren't notified."
          : 'Reports go to the moderation team. Describe what happened; include the room name if relevant.'}
        footer={<>
          <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="danger" loading={busy} disabled={dialog === 'report' && reason.trim().length < 5} onClick={confirm}>
            {dialog === 'block' ? 'Block' : 'Send report'}
          </Button>
        </>}
      >
        {dialog === 'report' && (
          <Field label="What happened?" hint="At least 5 characters.">
            <Textarea value={reason} maxLength={1000} onInput={(e) => setReason(e.currentTarget.value)} autofocus />
          </Field>
        )}
      </Dialog>
    </>
  );
}

function EditProfile({ user }: { user: SelfUser }) {
  const [f, setF] = useState({
    displayName: user.displayName, bio: user.bio, influences: user.influences, equipment: user.equipment,
    availability: user.availability, instruments: user.instruments, genres: user.genres, skill: user.skill ?? '',
    region: user.region ?? '', lookingForBand: user.lookingForBand,
  });
  const [busy, setBusy] = useState(false);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((o) => ({ ...o, [k]: v }));
  const toggle = <T extends string>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const save = async (e: Event) => {
    e.preventDefault();
    const name = f.displayName.trim();
    if (name.length < LIMITS.displayName.min || name.length > LIMITS.displayName.max) {
      setNameErr(`Use ${LIMITS.displayName.min}-${LIMITS.displayName.max} characters.`);
      document.getElementById('pf-name')?.focus();
      return;
    }
    setNameErr(null);
    setBusy(true);
    try {
      const { user: u } = await api.updateProfile({
        ...f, displayName: name, skill: (f.skill || null) as SelfUser['skill'], region: (f.region || null) as SelfUser['region'],
      });
      me.value = u;
      toast.success('Profile saved.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="stack gap-4" onSubmit={save} noValidate>
      <section class="panel form-section">
        <Field id="pf-name" label="Display name" error={nameErr}>
          <Input value={f.displayName} maxLength={LIMITS.displayName.max} onInput={(e) => set('displayName', e.currentTarget.value)} />
        </Field>
        <div class="form-grid">
          <Field label="Level" optional>
            <Select value={f.skill} placeholder="Not set" options={Object.entries(SKILL_LABEL).map(([value, l]) => ({ value, label: l }))} onChange={(e) => set('skill', e.currentTarget.value)} />
          </Field>
          <Field label="Region" optional hint="Coarse region only. Used to estimate latency.">
            <Select value={f.region} placeholder="Not set" options={REGIONS.map((r) => ({ value: r, label: REGION_LABEL[r] }))} onChange={(e) => set('region', e.currentTarget.value)} />
          </Field>
        </div>
        <fieldset class="field">
          <legend class="field-label">Instruments</legend>
          <div class="chip-group">
            {INSTRUMENTS.map((i) => (
              <button type="button" key={i} class="chip" aria-pressed={f.instruments.includes(i)} onClick={() => set('instruments', toggle(f.instruments, i))}>
                <Icon name={instrumentIcon(i)} size={14} />{label(i)}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset class="field">
          <legend class="field-label">Genres</legend>
          <div class="chip-group">
            {GENRES.map((g) => (
              <button type="button" key={g} class="chip" aria-pressed={f.genres.includes(g)} onClick={() => set('genres', toggle(f.genres, g))}>{label(g)}</button>
            ))}
          </div>
        </fieldset>
        <Switch label="Looking for a band" hint="Shows a badge on your profile and boosts you on other players' radar." checked={f.lookingForBand} onChange={(v) => set('lookingForBand', v)} />
      </section>

      <section class="panel form-section">
        <Field label="About" optional aside={`${f.bio.length}/${LIMITS.bio.max}`}>
          <Textarea value={f.bio} maxLength={LIMITS.bio.max} onInput={(e) => set('bio', e.currentTarget.value)} />
        </Field>
        <Field label="Influences" optional hint="Artists, records, styles.">
          <Input value={f.influences} maxLength={200} onInput={(e) => set('influences', e.currentTarget.value)} />
        </Field>
        <Field label="Equipment" optional hint="Interface, instruments, headphones. Helps others troubleshoot with you.">
          <Textarea rows={2} value={f.equipment} maxLength={300} onInput={(e) => set('equipment', e.currentTarget.value)} />
        </Field>
        <Field label="Availability" optional hint='e.g. "Weeknights 19-22 CET"'>
          <Input value={f.availability} maxLength={120} onInput={(e) => set('availability', e.currentTarget.value)} />
        </Field>
      </section>

      <div class="form-actions">
        <Button href="/settings" variant="ghost">Privacy settings</Button>
        <Button type="submit" variant="primary" loading={busy}>Save profile</Button>
      </div>
    </form>
  );
}

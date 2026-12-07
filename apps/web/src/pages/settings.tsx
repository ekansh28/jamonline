import { useEffect, useState } from 'preact/hooks';
import { LIMITS, type SelfUser } from '@jam/protocol';
import { api, HttpError } from '../api.ts';
import { me } from '../session.ts';
import { navigate } from '../router.ts';
import { AppShell, logout, PageHeader } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Field, Input, Switch } from '../ui/field.tsx';
import { Tabs } from '../ui/tabs.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { toast } from '../ui/toast.tsx';
import { theme } from '../ui/theme.ts';
import { dateFmt, errorMessage } from '../ui/format.ts';
import { useRequireAuth, useTitle } from '../ui/use-async.ts';
import { loadPrefs, savePrefs, weakDevice, type AudioPrefs } from '../studio/prefs.ts';

export default function Settings(_: { params: Record<string, string> }) {
  const user = useRequireAuth();
  useTitle('Settings');
  if (!user) return <AppShell><div class="page-loading" aria-busy="true" /></AppShell>;
  return (
    <AppShell width="narrow">
      <PageHeader title="Settings" />
      <div class="panel">
        <section class="settings-section" aria-labelledby="s-appearance">
          <header><h2 id="s-appearance">Appearance</h2><p>Saved in this browser.</p></header>
          <div class="settings-body">
            <Tabs
              variant="segmented" label="Theme" value={theme.value}
              onChange={(v) => { theme.value = v as 'dark' | 'light'; }}
              items={[{ id: 'dark', label: 'Dark', icon: 'moon' }, { id: 'light', label: 'Light', icon: 'sun' }]}
            />
            <p class="text-sm subtle">Dark is easier on the eyes in a dim practice room and is used by default.</p>
          </div>
        </section>

        <section class="settings-section" aria-labelledby="s-audio">
          <header><h2 id="s-audio">Audio</h2><p>Audio settings belong to the device you play on.</p></header>
          <div class="settings-body">
            <p class="text-sm muted">Choose your input and output, set your input level and measure your round-trip latency in the setup wizard. Run diagnostics to check your network before a session.</p>
            <div class="cluster">
              <Button icon="sliders" href="/setup">Open audio setup</Button>
              <Button icon="signal" variant="ghost" href="/diagnostics">Run diagnostics</Button>
            </div>
            <LowPowerSetting />
          </div>
        </section>

        <PrivacySection user={user} />

        <section class="settings-section" aria-labelledby="s-blocked">
          <header><h2 id="s-blocked">Blocked people</h2></header>
          <div class="settings-body">
            <p class="text-sm muted">
              You can block someone from their profile or from a room's participant list. A list for reviewing and
              unblocking people isn't available yet.
            </p>
          </div>
        </section>

        <section class="settings-section" aria-labelledby="s-account">
          <header><h2 id="s-account">Account</h2></header>
          <div class="settings-body">
            {user.guest && <KeepProfile />}
            <dl class="kv">
              {!user.guest && <><dt>Username</dt><dd>@{user.handle}</dd></>}
              <dt>Member since</dt><dd>{dateFmt.format(user.createdAt)}</dd>
            </dl>
            <div class="cluster">
              <Button icon="user" href={'/u/' + user.handle}>Edit profile</Button>
              <Button icon="logout" variant="ghost" onClick={logout}>{user.guest ? 'Sign out and forget me' : 'Log out'}</Button>
            </div>
          </div>
        </section>
      </div>

      <DeleteAccount guest={!!user.guest} />
    </AppShell>
  );
}

/** Low power profile: Auto / On / Off, applied the next time you join a room. */
function LowPowerSetting() {
  const [v, setV] = useState(loadPrefs().lowPower);
  const weak = weakDevice();
  return (
    <div style={{ marginTop: "var(--s-4)", display: "flex", flexDirection: "column", gap: "var(--s-2)" }}>
      <span class="text-sm" style={{ fontWeight: 'var(--fw-semibold)' }} aria-hidden="true">Low power mode</span>
      <Tabs variant="segmented" label="Low power mode" value={v}
        onChange={(x) => { const lp = x as AudioPrefs['lowPower']; savePrefs({ lowPower: lp }); setV(lp); }}
        items={[{ id: 'auto', label: 'Auto' }, { id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]} />
      <p class="text-sm subtle">
        Low power sends your sound in mono, in 10 ms packets, and draws the meters less often. That about halves the work your device does
        to send audio and adds about 5 ms of delay. Use it on a phone or an older laptop if you hear clicks or dropouts.
        {' '}On this device, Auto means {weak ? 'on' : 'off'}. Changes apply the next time you join a room.
      </p>
    </div>
  );
}

function PrivacySection({ user }: { user: SelfUser }) {
  const [pending, setPending] = useState<string | null>(null);
  const update = async (key: keyof SelfUser['privacy'], value: boolean) => {
    const prev = me.value!;
    const privacy = { ...prev.privacy, [key]: value };
    me.value = { ...prev, privacy }; // optimistic
    setPending(key);
    try {
      const { user: u } = await api.updateProfile({ privacy });
      me.value = u;
    } catch (e) {
      me.value = prev;
      toast.error('Not saved. ' + errorMessage(e));
    } finally { setPending(null); }
  };
  return (
    <section class="settings-section" aria-labelledby="s-privacy">
      <header><h2 id="s-privacy">Privacy</h2><p>Changes save immediately.</p></header>
      <div class="settings-body">
        <Switch
          label="Show me on Jam Radar"
          hint="Other musicians can find you as a suggested match. Turn off to be invisible to the radar; people can still open your profile by username."
          checked={user.privacy.discoverable}
          disabled={pending === 'discoverable'}
          onChange={(v) => update('discoverable', v)}
        />
        <Switch
          label="Show my region on my profile"
          hint="Only a coarse region (e.g. Europe West) is ever stored. It's still used privately to estimate latency for matches."
          checked={user.privacy.showRegion}
          disabled={pending === 'showRegion'}
          onChange={(v) => update('showRegion', v)}
        />
      </div>
    </section>
  );
}

/** No-login profile: add a username and password to keep it and use it on other devices. */
function KeepProfile() {
  const [handle, setHandle] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<{ handle?: string; pw?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (location.hash === '#keep') document.getElementById('keep-handle')?.focus(); }, []);
  const submit = async (e: Event) => {
    e.preventDefault();
    const h = LIMITS.handle;
    const errs: typeof err = {};
    if (handle.length < h.min || handle.length > h.max || !h.re.test(handle)) errs.handle = `${h.min}-${h.max} characters: a-z, 0-9 and _`;
    if (pw.length < LIMITS.password.min) errs.pw = `Use at least ${LIMITS.password.min} characters.`;
    setErr(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      me.value = (await api.claim({ handle, password: pw })).user;
      toast('Saved. Log in with @' + handle + ' on any device.');
    } catch (x) {
      if (x instanceof HttpError && x.status === 409) setErr({ handle: 'That username is taken. Try another.' });
      else setErr({ form: errorMessage(x) });
    } finally { setBusy(false); }
  };
  return (
    <form id="keep" class="stack gap-3" onSubmit={submit} noValidate aria-labelledby="keep-title">
      <h3 id="keep-title" class="text-md">Use this profile on other devices</h3>
      <p class="text-sm muted">You're using Jamonline without an account; your profile lives in this browser. Optional: add a username and password to keep it if you clear your browser, and to log in elsewhere. Nothing else changes.</p>
      <Field id="keep-handle" label="Username" error={err.handle} hint={`${LIMITS.handle.min}-${LIMITS.handle.max} characters: a-z, 0-9 and _`}>
        <Input value={handle} onInput={(e) => setHandle(e.currentTarget.value.toLowerCase().trim())} autocomplete="username" autocapitalize="none" spellcheck={false} maxLength={LIMITS.handle.max} />
      </Field>
      <Field label="Password" error={err.pw ?? err.form}>
        <Input type="password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} autocomplete="new-password" maxLength={LIMITS.password.max} />
      </Field>
      <div><Button type="submit" variant="primary" loading={busy}>Save username and password</Button></div>
    </form>
  );
}

function DeleteAccount({ guest }: { guest: boolean }) {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => { setOpen(false); setPw(''); setErr(null); };
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!guest && !pw) { setErr('Enter your password to confirm.'); return; }
    setBusy(true);
    try {
      await api.deleteAccount(guest ? undefined : pw);
      me.value = null;
      navigate('/', true);
      toast('Your account has been deleted.');
    } catch (x) {
      setErr(x instanceof HttpError && (x.status === 401 || x.status === 403) ? 'That password is not correct.' : errorMessage(x));
      setBusy(false);
    }
  };
  return (
    <section class="panel danger-zone settings-section" aria-labelledby="s-delete" style={{ marginTop: 'var(--s-6)' }}>
      <header><h2 id="s-delete">Delete account</h2></header>
      <div class="settings-body">
        <p class="text-sm muted">Permanently removes your account and profile from Jamonline. Recordings stored in your browser are not affected; download any you want to keep.</p>
        <div><Button variant="danger" icon="trash" onClick={() => setOpen(true)}>Delete account</Button></div>
      </div>
      <Dialog open={open} onClose={close} size="sm" title="Delete your account?" description={guest ? 'This is permanent. Your profile, rooms and connections are removed.' : 'This is permanent. Enter your password to confirm.'}
        footer={<><Button variant="ghost" onClick={close}>Keep account</Button><Button variant="danger" type="submit" form="del-form" loading={busy}>Delete permanently</Button></>}>
        <form id="del-form" class="stack gap-4" onSubmit={submit} noValidate>
          {guest ? err && <p class="text-sm" role="alert">{err}</p> : (
            <Field label="Password" error={err}>
              <Input type="password" autocomplete="current-password" value={pw} autofocus onInput={(e) => setPw(e.currentTarget.value)} />
            </Field>
          )}
        </form>
      </Dialog>
    </section>
  );
}

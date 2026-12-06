import { useEffect, useState } from 'preact/hooks';
import { LIMITS } from '@jam/protocol';
import { api, HttpError } from '../api.ts';
import { me, meLoaded } from '../session.ts';
import { navigate, path, query } from '../router.ts';
import { AppShell } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Field, Input } from '../ui/field.tsx';
import { Alert } from '../ui/empty-state.tsx';
import { errorMessage } from '../ui/format.ts';
import { useTitle } from '../ui/use-async.ts';

type Errors = Partial<Record<'handle' | 'displayName' | 'password', string>>;

function validate(signup: boolean, v: { handle: string; displayName: string; password: string }): Errors {
  const e: Errors = {};
  const h = LIMITS.handle;
  if (!v.handle) e.handle = 'Enter your username.';
  else if (signup && (v.handle.length < h.min || v.handle.length > h.max)) e.handle = `Use ${h.min}-${h.max} characters.`;
  else if (signup && !h.re.test(v.handle)) e.handle = 'Use lowercase letters, numbers and underscores only.';
  if (signup) {
    const d = v.displayName.trim();
    if (d.length < LIMITS.displayName.min) e.displayName = 'Enter the name other players will see.';
    else if (d.length > LIMITS.displayName.max) e.displayName = `Keep it under ${LIMITS.displayName.max} characters.`;
  }
  if (!v.password) e.password = 'Enter your password.';
  else if (signup && v.password.length < LIMITS.password.min) e.password = `Use at least ${LIMITS.password.min} characters.`;
  else if (v.password.length > LIMITS.password.max) e.password = `Use at most ${LIMITS.password.max} characters.`;
  return e;
}

/** Only allow same-origin relative paths as ?next= targets. */
function safeNext(raw: string | null) {
  return raw && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/home';
}

export default function Auth(_: { params: Record<string, string> }) {
  const signup = path.value === '/signup';
  useTitle(signup ? 'Create account' : 'Log in');
  const next = safeNext(query.value.get('next'));
  const [v, setV] = useState({ handle: '', displayName: '', password: '' });
  const [errors, setErrors] = useState<Errors>({});
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [showPw, setShowPw] = useState(false);

  // Already signed in: go where they were heading.
  useEffect(() => { if (meLoaded.value && me.value) navigate(next, true); }, [meLoaded.value, me.value]);
  // Reset when switching between /login and /signup.
  useEffect(() => { setErrors({}); setTouched(false); setFormError(null); }, [signup]);

  const update = (k: keyof typeof v) => (e: Event) => {
    const val = (e.currentTarget as HTMLInputElement).value;
    const nv = { ...v, [k]: k === 'handle' ? val.toLowerCase().trim() : val };
    setV(nv);
    if (touched) setErrors(validate(signup, nv));
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    setTouched(true);
    const errs = validate(signup, v);
    setErrors(errs);
    setFormError(null);
    if (Object.keys(errs).length) {
      const first = (['handle', 'displayName', 'password'] as const).find((k) => errs[k]);
      document.getElementById('auth-' + first)?.focus();
      return;
    }
    setBusy(true);
    try {
      const { user } = signup
        ? await api.register({ handle: v.handle, displayName: v.displayName.trim(), password: v.password })
        : await api.login({ handle: v.handle, password: v.password });
      me.value = user;
      navigate(next, true);
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) setFormError('That username and password do not match.');
      else if (err instanceof HttpError && err.status === 409) { setErrors({ handle: 'That username is taken. Try another.' }); document.getElementById('auth-handle')?.focus(); }
      else setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const nextQs = query.value.get('next') ? '?next=' + encodeURIComponent(next) : '';
  return (
    <AppShell width="full">
      <div class="container auth-wrap">
        <div class="panel auth-card stack gap-6">
          <div class="stack gap-2">
            <h1>{signup ? 'Create your account' : 'Log in to Jamonline'}</h1>
            <p class="muted text-sm">
              {signup ? 'Pick a username other musicians can find you by.' : 'Welcome back. Your rooms and bands are waiting.'}
            </p>
          </div>
          {formError && <Alert tone="danger" live>{formError}</Alert>}
          <form class="stack gap-4" onSubmit={submit} noValidate>
            <Field
              id="auth-handle"
              label="Username"
              error={errors.handle}
              hint={signup ? `${LIMITS.handle.min}-${LIMITS.handle.max} characters: a-z, 0-9 and _` : undefined}
            >
              <Input
                value={v.handle} onInput={update('handle')} autocomplete="username" autocapitalize="none"
                spellcheck={false} maxLength={LIMITS.handle.max} required
              />
            </Field>
            {signup && (
              <Field id="auth-displayName" label="Display name" error={errors.displayName} hint="Shown on your channel strip and profile.">
                <Input value={v.displayName} onInput={update('displayName')} autocomplete="nickname" maxLength={LIMITS.displayName.max} required />
              </Field>
            )}
            <Field
              id="auth-password"
              label="Password"
              error={errors.password}
              hint={signup ? `At least ${LIMITS.password.min} characters. A short phrase is easier to remember.` : undefined}
            >
              <PasswordInput
                value={v.password} onInput={update('password')} show={showPw} onToggle={() => setShowPw(!showPw)}
                autocomplete={signup ? 'new-password' : 'current-password'}
              />
            </Field>
            <Button type="submit" variant="primary" size="lg" block loading={busy}>
              {signup ? 'Create account' : 'Log in'}
            </Button>
          </form>
          <p class="text-sm muted">
            {signup
              ? <>Already have an account? <a href={'/login' + nextQs}>Log in</a></>
              : <>New to Jamonline? <a href={'/signup' + nextQs}>Create an account</a></>}
          </p>
        </div>
      </div>
    </AppShell>
  );
}

/** Password input with show/hide toggle. Field injects id/aria props, which we forward to the <input>. */
function PasswordInput({ show, onToggle, ...rest }: { show: boolean; onToggle: () => void; value: string; onInput: (e: Event) => void; autocomplete: string; id?: string }) {
  return (
    <div class="pw-wrap">
      <Input {...(rest as any)} type={show ? 'text' : 'password'} maxLength={LIMITS.password.max} required />
      <button type="button" class="pw-toggle" onClick={onToggle} aria-pressed={show} aria-label={show ? 'Hide password' : 'Show password'}>
        {show ? 'Hide' : 'Show'}
      </button>
    </div>
  );
}

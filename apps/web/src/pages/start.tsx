import { useEffect, useState } from 'preact/hooks';
import { LIMITS } from '@jam/protocol';
import { NAME_KEY, startWithName } from '../guest.ts';
import { me, meLoaded } from '../session.ts';
import { navigate, query } from '../router.ts';
import { AppShell } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Field, Input } from '../ui/field.tsx';
import { errorMessage } from '../ui/format.ts';
import { useTitle } from '../ui/use-async.ts';

function safeNext(raw: string | null): string {
  return raw && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/home';
}

/** No sign-up: a name is all it takes. Everything works; a password can be added later in Settings. */
export default function Start(_: { params: Record<string, string> }) {
  useTitle('Get started');
  const next = safeNext(query.value.get('next'));
  const [name, setName] = useState(localStorage.getItem(NAME_KEY) ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { if (meLoaded.value && me.value) navigate(next, true); }, [meLoaded.value, me.value]);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name.trim()) { setErr('Type the name other musicians will see.'); document.getElementById('start-name')?.focus(); return; }
    setBusy(true);
    setErr(null);
    try {
      await startWithName(name);
      navigate(next, true);
    } catch (x) {
      setErr(errorMessage(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell width="full">
      <div class="container auth-wrap">
        <div class="panel auth-card stack gap-6">
          <div class="stack gap-2">
            <h1>What should we call you?</h1>
            <p class="muted text-sm">No sign-up and no password. Your name is shown on your channel strip; you can change it any time.</p>
          </div>
          <form class="stack gap-4" onSubmit={submit} noValidate>
            <Field id="start-name" label="Your name" error={err ?? undefined}>
              <Input value={name} onInput={(e) => setName(e.currentTarget.value)} autocomplete="nickname" maxLength={LIMITS.displayName.max} autofocus required />
            </Field>
            <Button type="submit" variant="primary" size="lg" block loading={busy}>Continue</Button>
          </form>
          <p class="text-sm muted">
            Your profile stays on this browser. To use it on other devices, add a password later in Settings.{' '}
            Already did? <a href={'/login' + (query.value.get('next') ? '?next=' + encodeURIComponent(next) : '')}>Log in</a>
          </p>
        </div>
      </div>
    </AppShell>
  );
}

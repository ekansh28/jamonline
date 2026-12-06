import { useEffect, useState } from 'preact/hooks';
import { api, HttpError } from '../api.ts';
import { me, meLoaded } from '../session.ts';
import { navigate } from '../router.ts';
import { AppShell } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { EmptyState } from '../ui/empty-state.tsx';
import { errorMessage } from '../ui/format.ts';
import { useTitle } from '../ui/use-async.ts';

/** /i/:code - resolve an invite, then hand over to the room (/r/:id?invite=code). */
export default function Invite({ params }: { params: Record<string, string> }) {
  const code = params.code;
  useTitle('Opening invite');
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!meLoaded.value) return;
    if (!me.value) { navigate('/login?next=' + encodeURIComponent('/i/' + code), true); return; }
    let live = true;
    setError(null);
    api.resolveInvite(code).then(
      ({ room }) => { if (live) navigate(`/r/${encodeURIComponent(room.id)}?invite=${encodeURIComponent(code)}`, true); },
      (e) => { if (live) setError(e); },
    );
    return () => { live = false; };
  }, [code, meLoaded.value, me.value, attempt]);

  const notFound = error instanceof HttpError && (error.status === 404 || error.status === 410);
  return (
    <AppShell width="form">
      <div class="center-page">
        {!error ? (
          <div class="center-card" aria-live="polite" aria-busy="true">
            <span class="spinner" aria-hidden="true" />
            <h1 style={{ fontSize: 'var(--fs-xl)' }}>Opening invite</h1>
            <p class="muted">Finding the room for code <span class="mono">{code}</span>...</p>
          </div>
        ) : (
          <EmptyState
            icon="link"
            tone="error"
            title={notFound ? 'This invite has expired or does not exist' : "Couldn't open this invite"}
            actions={<>
              {!notFound && <Button variant="primary" onClick={() => setAttempt(attempt + 1)}>Try again</Button>}
              <Button href="/rooms">Browse rooms</Button>
            </>}
          >
            <p>{notFound ? 'Ask the host for a new link. Invites stop working when the room closes.' : errorMessage(error)}</p>
          </EmptyState>
        )}
      </div>
    </AppShell>
  );
}

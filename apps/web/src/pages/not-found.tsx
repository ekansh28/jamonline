import { me } from '../session.ts';
import { path } from '../router.ts';
import { AppShell } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { useTitle } from '../ui/use-async.ts';

export default function NotFound(_: { params: Record<string, string> }) {
  useTitle('Page not found');
  return (
    <AppShell width="form">
      <div class="center-page">
        <div class="center-card">
          <p class="big-code" aria-hidden="true">404</p>
          <h1 style={{ fontSize: 'var(--fs-xl)' }}>Nothing at this address</h1>
          <p class="muted">There's no page at <span class="mono">{path.value}</span>. If someone sent you a room link, ask them for a fresh invite.</p>
          <div class="cluster" style={{ marginTop: 'var(--s-2)' }}>
            <Button variant="primary" href={me.value ? '/home' : '/'}>{me.value ? 'Go to dashboard' : 'Go to home page'}</Button>
            <Button href="/rooms">Browse rooms</Button>
          </div>
        </div>
      </div>
    </AppShell>
  );
}

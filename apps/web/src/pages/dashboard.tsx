import { useEffect, useState } from 'preact/hooks';
import { maybeProbeEdge } from '../net/edge-probe.ts';
import { api } from '../api.ts';
import { navigate } from '../router.ts';
import { AppShell, PageHeader } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Icon, type IconName } from '../ui/icons.tsx';
import { Input } from '../ui/field.tsx';
import { EmptyState, ErrorState, Skeleton } from '../ui/empty-state.tsx';
import { dateTimeFmt, duration, relativeTime, timeFmt } from '../ui/format.ts';
import { useAsync, useRequireAuth, useTitle } from '../ui/use-async.ts';

const ACTIONS: { href: string; icon: IconName; title: string; body: string }[] = [
  { href: '/rooms/new', icon: 'plus', title: 'Create a room', body: 'Pick a mode, set tempo and capacity, get an invite link.' },
  { href: '/setup', icon: 'sliders', title: 'Audio setup', body: 'Choose your interface, set levels and measure your round-trip latency.' },
  { href: '/diagnostics', icon: 'signal', title: 'Diagnostics', body: 'Check your network path, jitter and packet loss before a session.' },
];

/** Accepts a bare code or a full invite URL (…/i/CODE). */
function parseInvite(raw: string) {
  const s = raw.trim();
  const m = s.match(/\/i\/([^/?#\s]+)/);
  return m ? m[1] : s.replace(/[^A-Za-z0-9_-]/g, '');
}

export default function Dashboard(_: { params: Record<string, string> }) {
  // Measure delay to the nearest Cloudflare location now and then, for measured-delay matchmaking.
  useEffect(() => { void maybeProbeEdge(); }, []);
  const user = useRequireAuth();
  useTitle('Home');
  const ready = !!user;
  const rehearsals = useAsync(() => api.rehearsals().then((r) => r.rehearsals), [], ready);
  const history = useAsync(() => api.history().then((r) => r.sessions), [], ready);
  const [code, setCode] = useState('');
  const [codeErr, setCodeErr] = useState(false);

  if (!user) return <AppShell><div class="page-loading" aria-busy="true" /></AppShell>;

  const upcoming = (rehearsals.data ?? []).filter((r) => r.startsAt + r.durationMin * 60_000 > Date.now()).sort((a, b) => a.startsAt - b.startsAt);

  return (
    <AppShell>
      <PageHeader
        title={`Hi, ${user.displayName.split(' ')[0]}`}
        description="Start a session, check your setup, or pick up where you left off."
        actions={<Button variant="primary" icon="rooms" href="/rooms">Browse rooms</Button>}
      />

      <section aria-label="Quick actions" class="quick-grid">
        {ACTIONS.slice(0, 1).map((a) => <QuickLink key={a.href} {...a} />)}
        <div class="panel quick">
          <div class="quick-top"><span class="quick-icon"><Icon name="link" size={18} /></span></div>
          <h2 id="join-code-title">Join by invite</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const c = parseInvite(code);
              if (!c) { setCodeErr(true); document.getElementById('invite-code')?.focus(); return; }
              navigate('/i/' + encodeURIComponent(c));
            }}
          >
            <Input
              id="invite-code" size="sm" placeholder="Code or invite link" value={code}
              aria-labelledby="join-code-title" aria-invalid={codeErr || undefined}
              aria-describedby={codeErr ? 'invite-code-err' : undefined}
              onInput={(e) => { setCode(e.currentTarget.value); setCodeErr(false); }}
              autocomplete="off" spellcheck={false}
            />
            <Button type="submit" size="sm">Join</Button>
          </form>
          {codeErr && <p class="field-error" id="invite-code-err" role="alert">Paste an invite code or link.</p>}
        </div>
        {ACTIONS.slice(1).map((a) => <QuickLink key={a.href} {...a} />)}
      </section>

      <div class="split" style={{ marginTop: 'var(--s-8)' }}>
        <section class="panel" aria-labelledby="hist-title">
          <div class="panel-head"><h2 id="hist-title">Recent sessions</h2></div>
          <div aria-busy={history.loading}>
            {history.loading && !history.data ? <div class="panel-body"><Skeleton rows={3} height={44} /></div>
              : history.error ? <div class="panel-body"><ErrorState compact error={history.error} what="your sessions" onRetry={history.reload} /></div>
              : !history.data?.length ? (
                <div class="panel-body">
                  <EmptyState compact icon="clock" title="No sessions yet" actions={<Button size="sm" href="/rooms">Find a room</Button>}>
                    <p>Rooms you join will show up here so you can get back to them quickly.</p>
                  </EmptyState>
                </div>
              ) : (
                <ul class="plain list">
                  {history.data.slice(0, 8).map((s) => (
                    <li key={s.roomId + s.joinedAt} class="list-row">
                      <span class="quick-icon" aria-hidden="true"><Icon name="waveform" size={18} /></span>
                      <div class="grow">
                        <a href={'/r/' + encodeURIComponent(s.roomId)} class="truncate" style={{ display: 'block', fontWeight: 500 }}>{s.roomName}</a>
                        <span class="text-sm subtle">
                          {relativeTime(s.joinedAt)}
                          {s.leftAt ? <> · <span class="mono">{duration((s.leftAt - s.joinedAt) / 1000)}</span></> : ' · still open'}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </div>
        </section>

        <section class="panel" aria-labelledby="reh-title">
          <div class="panel-head">
            <h2 id="reh-title">Upcoming rehearsals</h2>
            <a href="/bands" class="text-sm">Bands</a>
          </div>
          <div aria-busy={rehearsals.loading}>
            {rehearsals.loading && !rehearsals.data ? <div class="panel-body"><Skeleton rows={2} height={44} /></div>
              : rehearsals.error ? <div class="panel-body"><ErrorState compact error={rehearsals.error} what="rehearsals" onRetry={rehearsals.reload} /></div>
              : !upcoming.length ? (
                <div class="panel-body">
                  <EmptyState compact icon="calendar" title="Nothing scheduled" actions={<Button size="sm" href="/bands">Schedule a rehearsal</Button>}>
                    <p>Rehearsals you schedule with your bands appear here.</p>
                  </EmptyState>
                </div>
              ) : (
                <ul class="plain list">
                  {upcoming.slice(0, 5).map((r) => {
                    const d = new Date(r.startsAt);
                    return (
                      <li key={r.id} class="list-row">
                        <span class="date-tile" aria-hidden="true">
                          <span class="m">{d.toLocaleString(undefined, { month: 'short' })}</span>
                          <span class="d">{d.getDate()}</span>
                        </span>
                        <div class="grow">
                          <strong class="truncate" style={{ display: 'block' }}>{r.title}</strong>
                          <span class="text-sm subtle">
                            <span class="visually-hidden">{dateTimeFmt.format(d)}, </span>
                            <span aria-hidden="true">{timeFmt.format(d)}</span> · {r.durationMin} min
                          </span>
                        </div>
                        {r.roomId && <Button size="sm" href={'/r/' + encodeURIComponent(r.roomId)}>Open</Button>}
                      </li>
                    );
                  })}
                </ul>
              )}
          </div>
        </section>
      </div>
    </AppShell>
  );
}

function QuickLink({ href, icon, title, body }: { href: string; icon: IconName; title: string; body: string }) {
  return (
    <a href={href} class="panel quick">
      <div class="quick-top">
        <span class="quick-icon"><Icon name={icon} size={18} /></span>
        <Icon name="arrow-right" size={18} class="quick-go" />
      </div>
      <h2>{title}</h2>
      <p>{body}</p>
    </a>
  );
}

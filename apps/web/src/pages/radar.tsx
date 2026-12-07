import { useEffect, useState } from 'preact/hooks';
import { maybeProbeEdge } from '../net/edge-probe.ts';
import { api, type RadarMatch } from '../api.ts';
import { AppShell, PageHeader } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Icon, instrumentIcon } from '../ui/icons.tsx';
import { Avatar } from '../ui/avatar.tsx';
import { Badge } from '../ui/badge.tsx';
import { EmptyState, ErrorState, Skeleton } from '../ui/empty-state.tsx';
import { toast } from '../ui/toast.tsx';
import { errorMessage, label, REGION_LABEL, SKILL_LABEL } from '../ui/format.ts';
import { useAsync, useRequireAuth, useTitle } from '../ui/use-async.ts';

/** A measured delay in plain words, on the same bands as the in-room grades. */
function measuredText(ms: number, played: boolean) {
  const how = played ? 'measured when you played' : 'measured';
  if (ms <= 20) return { text: `About ${ms} ms apart`, tone: 'ok' as const, hint: `Feels like the same room (${how})` };
  if (ms <= 35) return { text: `About ${ms} ms apart`, tone: 'ok' as const, hint: `Good for Live Jam (${how})` };
  if (ms <= 50) return { text: `About ${ms} ms apart`, tone: 'warn' as const, hint: `Playable at slower tempos (${how})` };
  return { text: `About ${ms} ms apart`, tone: 'neutral' as const, hint: `Try Interval Jam (${how})` };
}

function distanceText(d: number) {
  if (d <= 0) return { text: 'Same region', tone: 'ok' as const, hint: 'Good for Live Jam' };
  if (d === 1) return { text: 'Neighbouring region', tone: 'ok' as const, hint: 'Live Jam likely works' };
  if (d === 2) return { text: 'Further away', tone: 'warn' as const, hint: 'Test latency first' };
  return { text: 'Far away', tone: 'neutral' as const, hint: 'Try Interval Jam' };
}

export default function Radar(_: { params: Record<string, string> }) {
  // Measure delay to the nearest Cloudflare location now and then, for measured-delay matchmaking.
  useEffect(() => { void maybeProbeEdge(); }, []);
  const user = useRequireAuth();
  useTitle('Jam Radar');
  const radar = useAsync(() => api.radar().then((r) => r.matches), [], !!user);

  if (!user) return <AppShell><div class="page-loading" aria-busy="true" /></AppShell>;
  const incomplete = !user.instruments.length || !user.region;

  return (
    <AppShell>
      <PageHeader
        title="Jam Radar"
        description="Musicians who might fit with you, ranked by instruments that complement yours, shared genres, level and the delay between you: measured when you have played together or share a nearby Cloudflare location, otherwise estimated from your regions."
      />
      {incomplete && (
        <div class="alert alert-info" style={{ marginBottom: 'var(--s-5)' }}>
          <Icon name="info" size={18} />
          <div class="alert-content">
            <p class="alert-title">Better matches need a fuller profile</p>
            <p class="alert-body">Add your instruments and region so the radar can find complementary players near you. <a href={'/u/' + user.handle}>Edit profile</a></p>
          </div>
        </div>
      )}
      <section aria-label="Matches" aria-busy={radar.loading}>
        {radar.loading && !radar.data ? <Skeleton rows={3} height={120} />
          : radar.error ? <ErrorState error={radar.error} what="matches" onRetry={radar.reload} />
          : !radar.data?.length ? (
            <EmptyState icon="radar" title="No matches yet" actions={<Button href={'/u/' + user.handle} icon="edit">Edit profile</Button>}>
              <p>The radar only shows people who have made themselves discoverable. As more musicians fill in their profiles, matches will appear here.</p>
            </EmptyState>
          ) : (
            <ul class="plain stack gap-3">
              {radar.data.map((m) => <MatchCard key={m.user.id} m={m} />)}
            </ul>
          )}
      </section>
      <p class="text-sm subtle" style={{ marginTop: 'var(--s-6)' }}>
        You appear on other people's radar only if discovery is on in <a href="/settings">Settings</a>. Matching uses your coarse region, the delay from your browser to its nearest Cloudflare data centre, and the delay to people you have played with. Those delays are never shown to anyone, only the estimate between you and a match, and your location is never used.
      </p>
    </AppShell>
  );
}

function MatchCard({ m }: { m: RadarMatch }) {
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle');
  const u = m.user;
  const dist = m.estMs != null ? measuredText(m.estMs, m.estSource === 'played') : distanceText(m.regionDistance);
  const pct = Math.round(Math.max(0, Math.min(1, m.score > 1 ? m.score / 100 : m.score)) * 100);
  const add = async () => {
    setState('busy');
    try {
      await api.addFriend(u.handle);
      setState('sent');
      toast.success(`Friend request sent to ${u.displayName}.`);
    } catch (e) {
      setState('idle');
      toast.error(errorMessage(e));
    }
  };
  return (
    <li class="panel match">
      <Avatar name={u.displayName} seed={u.id} size="lg" />
      <div class="stack gap-3" style={{ minWidth: 0 }}>
        <div class="stack gap-1">
          <div class="cluster gap-2">
            <h2 class="text-lg" style={{ fontSize: 'var(--fs-lg)' }}>{u.displayName}</h2>
            <span class="subtle text-sm">@{u.handle}</span>
            {u.lookingForBand && <Badge tone="accent" dot>Looking for a band</Badge>}
          </div>
          <div class="cluster gap-3 text-sm muted">
            <span class="score" title="Match score">
              <span class="score-bar" aria-hidden="true"><i style={{ width: pct + '%' }} /></span>
              <span class="mono">{pct}%</span><span class="visually-hidden"> match</span>
            </span>
            <span class="row gap-1"><Icon name="globe" size={16} />{u.region ? REGION_LABEL[u.region] : 'Region hidden'}</span>
            <Badge tone={dist.tone}>{dist.text}</Badge>
            <span class="subtle">{dist.hint}</span>
          </div>
        </div>
        {(u.instruments.length > 0 || u.genres.length > 0) && (
          <div class="cluster gap-2">
            {u.instruments.map((i) => <Badge key={i} icon={instrumentIcon(i)}>{label(i)}</Badge>)}
            {u.genres.slice(0, 4).map((g) => <Badge key={g} outline>{label(g)}</Badge>)}
            {u.skill && <Badge outline>{SKILL_LABEL[u.skill]}</Badge>}
          </div>
        )}
        {m.reasons.length > 0 && (
          <ul class="plain reasons" aria-label="Why this match">
            {m.reasons.map((r) => <li key={r}><Icon name="check" size={16} />{r}</li>)}
          </ul>
        )}
      </div>
      <div class="match-actions">
        <Button size="sm" href={'/u/' + encodeURIComponent(u.handle)} icon="user">View profile</Button>
        <Button
          size="sm" variant={state === 'sent' ? 'ghost' : 'primary'} icon={state === 'sent' ? 'check' : 'user-plus'}
          loading={state === 'busy'} disabled={state === 'sent'} onClick={add}
        >
          {state === 'sent' ? 'Request sent' : 'Add friend'}
        </Button>
      </div>
    </li>
  );
}

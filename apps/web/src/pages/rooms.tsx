import { useEffect, useState } from 'preact/hooks';
import { GENRES, INSTRUMENTS, REGIONS } from '@jam/protocol';
import { api, type RoomFilters } from '../api.ts';
import { me } from '../session.ts';
import { navigate, query } from '../router.ts';
import { AppShell, PageHeader } from '../ui/shell.tsx';
import { Button } from '../ui/button.tsx';
import { Icon } from '../ui/icons.tsx';
import { Field, Input, Select } from '../ui/field.tsx';
import { EmptyState, ErrorState, Skeleton } from '../ui/empty-state.tsx';
import { RoomRow } from '../ui/room-row.tsx';
import { label, LANGUAGES, MODE_INFO, REGION_LABEL, SKILL_LABEL } from '../ui/format.ts';
import { useAsync, useTitle } from '../ui/use-async.ts';

const KEYS = ['q', 'mode', 'genre', 'skill', 'language', 'region', 'instrument'] as const;
const opts = (list: readonly string[], fmt: (s: string) => string = label) => list.map((v) => ({ value: v, label: fmt(v) }));

const MODE_OPTS = (Object.keys(MODE_INFO) as (keyof typeof MODE_INFO)[]).map((m) => ({ value: m, label: MODE_INFO[m].label }));
const GENRE_OPTS = opts(GENRES);
const SKILL_OPTS = (Object.keys(SKILL_LABEL) as (keyof typeof SKILL_LABEL)[]).map((s) => ({ value: s, label: SKILL_LABEL[s] }));
const LANG_OPTS = LANGUAGES.map(([value, l]) => ({ value, label: l }));
const REGION_OPTS = opts(REGIONS, (r) => REGION_LABEL[r as keyof typeof REGION_LABEL]);
const INSTR_OPTS = opts(INSTRUMENTS);

function readFilters(): RoomFilters {
  const q = query.value;
  const f: RoomFilters = {};
  for (const k of KEYS) { const v = q.get(k); if (v) f[k] = v; }
  return f;
}

export default function Rooms(_: { params: Record<string, string> }) {
  useTitle('Rooms');
  const filters = readFilters();
  const key = JSON.stringify(filters);
  const [search, setSearch] = useState(filters.q ?? '');
  const rooms = useAsync(() => api.rooms(filters).then((r) => r.rooms), [key]);

  // Debounced search -> URL (shareable, survives reload).
  useEffect(() => {
    if ((filters.q ?? '') === search.trim()) return;
    const t = setTimeout(() => setFilter('q', search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const selectCount = KEYS.filter((k) => k !== 'q' && filters[k]).length;
  const active = selectCount + (filters.q ? 1 : 0);
  const [open, setOpen] = useState(false);
  const list = rooms.data ?? [];

  return (
    <AppShell>
      <PageHeader
        title="Rooms"
        description="Public rooms open right now. Check the mode and region before you join: Live and Studio rooms work best with players nearby."
        actions={<Button variant="primary" icon="plus" href={me.value ? '/rooms/new' : '/login?next=%2Frooms%2Fnew'}>Create room</Button>}
      />

      <form class={'panel filters' + (open ? ' is-open' : '')} role="search" aria-label="Filter rooms" onSubmit={(e) => { e.preventDefault(); setFilter('q', search.trim()); }}>
        <div class="search-row">
          <Field label="Search">
            <SearchBox value={search} onInput={setSearch} />
          </Field>
          <Button size="sm" class="filters-toggle" icon="settings" aria-expanded={open} onClick={() => setOpen(!open)}>
            Filters{selectCount ? ` (${selectCount})` : ''}
          </Button>
        </div>
        <Field class="filter-select" label="Mode"><Select size="sm" placeholder="Any mode" options={MODE_OPTS} value={filters.mode ?? ''} onChange={(e) => setFilter('mode', e.currentTarget.value)} /></Field>
        <Field class="filter-select" label="Genre"><Select size="sm" placeholder="Any genre" options={GENRE_OPTS} value={filters.genre ?? ''} onChange={(e) => setFilter('genre', e.currentTarget.value)} /></Field>
        <Field class="filter-select" label="Level"><Select size="sm" placeholder="Any level" options={SKILL_OPTS} value={filters.skill ?? ''} onChange={(e) => setFilter('skill', e.currentTarget.value)} /></Field>
        <Field class="filter-select" label="Language"><Select size="sm" placeholder="Any language" options={LANG_OPTS} value={filters.language ?? ''} onChange={(e) => setFilter('language', e.currentTarget.value)} /></Field>
        <Field class="filter-select" label="Region"><Select size="sm" placeholder="Any region" options={REGION_OPTS} value={filters.region ?? ''} onChange={(e) => setFilter('region', e.currentTarget.value)} /></Field>
        <Field class="filter-select" label="Needs"><Select size="sm" placeholder="Any instrument" options={INSTR_OPTS} value={filters.instrument ?? ''} onChange={(e) => setFilter('instrument', e.currentTarget.value)} /></Field>
      </form>

      <div class="result-meta">
        <span aria-live="polite">
          {rooms.loading ? 'Loading rooms...' : rooms.error ? '' : `${list.length} ${list.length === 1 ? 'room' : 'rooms'}`}
        </span>
        <span class="cluster gap-2">
          {active > 0 && <Button size="sm" variant="ghost" icon="close" onClick={() => { setSearch(''); navigate('/rooms', true); }}>Clear filters</Button>}
          <Button size="sm" variant="ghost" icon="refresh" onClick={rooms.reload} disabled={rooms.loading}>Refresh</Button>
        </span>
      </div>

      <section aria-label="Room list" aria-busy={rooms.loading}>
        {rooms.loading && !rooms.data ? <Skeleton rows={4} height={84} />
          : rooms.error ? <ErrorState error={rooms.error} what="rooms" onRetry={rooms.reload} />
          : !list.length ? (
            <EmptyState
              icon="rooms"
              title={active ? 'No rooms match these filters' : 'No public rooms open right now'}
              actions={<>
                <Button variant="primary" icon="plus" href={me.value ? '/rooms/new' : '/login?next=%2Frooms%2Fnew'}>Open a room</Button>
                {active > 0 && <Button onClick={() => { setSearch(''); navigate('/rooms', true); }}>Clear filters</Button>}
              </>}
            >
              <p>{active ? 'Try widening the region or removing a filter.' : 'Open one yourself and share the invite link, or check back later.'}</p>
            </EmptyState>
          ) : (
            <div class="panel room-list">
              {list.map((r) => <RoomRow key={r.id} room={r} />)}
            </div>
          )}
      </section>
    </AppShell>
  );
}

function setFilter(k: (typeof KEYS)[number], v: string) {
  const q = new URLSearchParams(query.value);
  if (v) q.set(k, v); else q.delete(k);
  const s = q.toString();
  navigate('/rooms' + (s ? '?' + s : ''), true);
}

function SearchBox({ value, onInput, ...rest }: { value: string; onInput: (v: string) => void; id?: string }) {
  return (
    <span class="search-input">
      <Icon name="search" size={16} />
      <Input {...(rest as any)} size="sm" type="search" placeholder="Room name or description" value={value} onInput={(e) => onInput(e.currentTarget.value)} />
    </span>
  );
}

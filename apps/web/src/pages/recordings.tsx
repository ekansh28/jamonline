import { useEffect, useMemo, useState } from 'preact/hooks';
import { AppShell, PageHeader } from '../ui/shell.tsx';
import { Button, IconButton } from '../ui/button.tsx';
import { Icon } from '../ui/icons.tsx';
import { Badge } from '../ui/badge.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { EmptyState, ErrorState, Skeleton } from '../ui/empty-state.tsx';
import { toast } from '../ui/toast.tsx';
import { bytes, dateTimeFmt, duration } from '../ui/format.ts';
import { useAsync, useTitle } from '../ui/use-async.ts';
import { Tabs } from '../ui/tabs.tsx';
import { exportStem, FORMAT_INFO, opusSupported, type ExportFormat } from '../audio/export.ts';

/** Shape written by the studio recorder (IndexedDB "jam-recordings" / store "takes", keyPath "id"). */
export interface Take {
  id: string;
  roomName: string;
  startedAt: number;
  durationSec: number;
  sampleRate: number;
  tracks: { name: string; channels: number; blob: Blob }[];
  markers: { t: number; label: string }[];
}

const DB = 'jam-recordings';
const STORE = 'takes';

function req<T>(r: IDBRequest<T>) {
  return new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

/** Open the DB only if it already exists: never create an empty v1 DB that would block the studio's own upgrade. */
async function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') throw new Error('This browser does not support local storage for recordings.');
  if ('databases' in indexedDB) {
    const list = await indexedDB.databases();
    if (!list.some((d) => d.name === DB)) return null;
  }
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB);
    // Only reached on browsers without databases() and no existing DB: create the store with the agreed shape.
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('Recordings are busy in another tab. Close the studio there and try again.'));
  });
}

async function loadTakes(): Promise<Take[]> {
  const db = await openDb();
  if (!db) return [];
  try {
    if (!db.objectStoreNames.contains(STORE)) return [];
    const all = await req(db.transaction(STORE, 'readonly').objectStore(STORE).getAll()) as Take[];
    return all.sort((a, b) => b.startedAt - a.startedAt);
  } finally { db.close(); }
}

async function deleteTake(id: string) {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  } finally { db.close(); }
}

const safeName = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'take';
function stemFilename(t: Take, track: Take['tracks'][number], format: ExportFormat = 'wav') {
  const d = new Date(t.startedAt);
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  return `${safeName(t.roomName)}_${stamp}_${safeName(track.name)}.${FORMAT_INFO[format].ext}`;
}
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function Recordings(_: { params: Record<string, string> }) {
  useTitle('Recordings');
  const takes = useAsync(loadTakes, []);
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);
  const [confirm, setConfirm] = useState<Take | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    navigator.storage?.estimate?.().then((e) => setEstimate({ usage: e.usage ?? 0, quota: e.quota ?? 0 }), () => {});
  }, [takes.data]);

  const remove = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      await deleteTake(confirm.id);
      takes.set((takes.data ?? []).filter((t) => t.id !== confirm.id));
      toast.success('Take deleted from this device.');
      setConfirm(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete the take.');
    } finally { setBusy(false); }
  };

  const list = takes.data ?? [];
  return (
    <AppShell>
      <PageHeader
        title="Recordings"
        description="Stems recorded in Studio sessions. They are stored only in this browser on this device; download them (WAV, FLAC or Opus) to keep them."
        actions={estimate && estimate.quota > 0 && (
          <div class="stack gap-1 text-xs subtle" title="Browser storage used by this site">
            <span>Using {bytes(estimate.usage)} of {bytes(estimate.quota)} on this device</span>
            <span class="storage-bar" aria-hidden="true"><i style={{ width: Math.min(100, (estimate.usage / estimate.quota) * 100) + '%' }} /></span>
          </div>
        )}
      />

      <section aria-label="Takes" aria-busy={takes.loading}>
        {takes.loading && !takes.data ? <Skeleton rows={2} height={140} />
          : takes.error ? <ErrorState error={takes.error} what="recordings" onRetry={takes.reload} />
          : !list.length ? (
            <EmptyState icon="record" title="No recordings on this device" actions={<Button variant="primary" icon="plus" href="/rooms/new">Start a Studio session</Button>}>
              <p>
                Open a room in <strong>Studio Session</strong> mode and press record. Each player is captured as a separate
                WAV stem at full quality, straight from their own interface, so network glitches don't end up in the recording.
              </p>
              <p>Takes are kept here, in this browser. Clearing site data or using a different browser or device won't show them.</p>
            </EmptyState>
          ) : (
            <div class="stack gap-4">
              {list.map((t) => <TakeCard key={t.id} take={t} onDelete={() => setConfirm(t)} />)}
            </div>
          )}
      </section>

      <Dialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        size="sm"
        title="Delete this take?"
        description={confirm ? `${confirm.roomName}, ${dateTimeFmt.format(confirm.startedAt)}. All ${confirm.tracks.length} stems are removed from this device. This can't be undone.` : undefined}
        footer={<><Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button><Button variant="danger" icon="trash" loading={busy} onClick={remove}>Delete take</Button></>}
      />
    </AppShell>
  );
}

const FORMAT_KEY = 'jam.export.v1';
const savedFormat = (): ExportFormat => { const f = localStorage.getItem(FORMAT_KEY); return f === 'flac' || f === 'opus' ? f : 'wav'; };

function TakeCard({ take, onDelete }: { take: Take; onDelete: () => void }) {
  const [playing, setPlaying] = useState<number | null>(null);
  const [format, setFormat] = useState<ExportFormat>(savedFormat);
  const [busy, setBusy] = useState<string | null>(null);
  const formats = (['wav', 'flac', 'opus'] as const).filter((f) => f !== 'opus' || opusSupported());
  /** Convert (if needed) and download stems one after another; WAV goes straight out. */
  const save = async (tracks: Take['tracks']) => {
    try {
      for (const [i, tr] of tracks.entries()) {
        setBusy(format === 'wav' ? null : `Converting ${tr.name} to ${FORMAT_INFO[format].label} (${i + 1} of ${tracks.length})…`);
        const blob = await exportStem(tr.blob, format);
        download(blob, stemFilename(take, tr, format));
        if (format === 'wav' && i < tracks.length - 1) await new Promise((r) => setTimeout(r, 300));
      }
    } catch (e) {
      toast.error(`Could not make the ${FORMAT_INFO[format].label} file: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(null); }
  };
  const size = useMemo(() => take.tracks.reduce((a, t) => a + (t.blob?.size ?? 0), 0), [take]);
  const [url, setUrl] = useState<string | null>(null);

  // One object URL at a time, revoked when switching tracks or unmounting.
  useEffect(() => {
    if (playing === null) { setUrl(null); return; }
    const u = URL.createObjectURL(take.tracks[playing].blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [playing, take]);

  const headId = 'take-' + take.id;
  return (
    <article class="panel" aria-labelledby={headId}>
      <header class="take-head">
        <div class="stack gap-1" style={{ minWidth: 0 }}>
          <h2 id={headId} style={{ fontSize: 'var(--fs-lg)' }}>{take.roomName}</h2>
          <div class="take-meta">
            <span>{dateTimeFmt.format(take.startedAt)}</span>
            <span>Length <span class="mono">{duration(take.durationSec)}</span></span>
            <span><span class="mono">{(take.sampleRate / 1000).toFixed(take.sampleRate % 1000 ? 1 : 0)}</span> kHz</span>
            <span>{take.tracks.length} {take.tracks.length === 1 ? 'stem' : 'stems'}</span>
            <span class="mono">{bytes(size)}</span>
          </div>
        </div>
        <div class="cluster">
          <Tabs variant="segmented" label="Download format" value={format}
            onChange={(f) => { setFormat(f as ExportFormat); localStorage.setItem(FORMAT_KEY, f); }}
            items={formats.map((f) => ({ id: f, label: FORMAT_INFO[f].label }))} />
          <Button size="sm" icon="download" loading={!!busy} onClick={() => save(take.tracks)}>
            Download all
          </Button>
          <IconButton size="sm" icon="trash" label={`Delete take ${take.roomName}`} onClick={onDelete} />
        </div>
      </header>
      <p class="take-hint text-xs subtle" role="status" aria-live="polite">{busy ?? FORMAT_INFO[format].hint}</p>
      <ul class="plain">
        {take.tracks.map((tr, i) => (
          <li key={i} class="track">
            <IconButton
              size="sm" variant="secondary" icon={playing === i ? 'stop' : 'play'}
              label={(playing === i ? 'Stop ' : 'Play ') + tr.name}
              pressed={playing === i}
              onClick={() => setPlaying(playing === i ? null : i)}
            />
            <div class="stack gap-1" style={{ minWidth: 0 }}>
              <span class="track-name truncate">{tr.name}</span>
              <span class="text-xs subtle">{tr.channels === 1 ? 'Mono' : tr.channels === 2 ? 'Stereo' : tr.channels + ' ch'} · WAV · <span class="mono">{bytes(tr.blob?.size ?? 0)}</span></span>
            </div>
            <IconButton size="sm" icon="download" label={`Download ${tr.name} stem as ${FORMAT_INFO[format].label}`} disabled={!!busy} onClick={() => save([tr])} />
            {playing === i && url && <audio src={url} controls autoplay onEnded={() => setPlaying(null)} aria-label={`${tr.name} playback`} />}
          </li>
        ))}
      </ul>
      {take.markers.length > 0 && (
        <div class="markers" aria-label="Markers">
          <Icon name="marker" size={16} class="subtle" />
          {take.markers.map((m, i) => <Badge key={i} outline><span class="mono">{duration(m.t)}</span> {m.label}</Badge>)}
        </div>
      )}
    </article>
  );
}

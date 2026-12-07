// Stem export formats (T4.8). Recordings are stored as 24-bit WAV; FLAC (lossless, about half the size,
// encoded in a Worker) and Opus (small, for sharing; WebCodecs) are made when you download.
import { decodeWav } from './flac.ts';
import { encodeOpusFile } from './ogg-opus.ts';

export type ExportFormat = 'wav' | 'flac' | 'opus';
export const FORMAT_INFO: Record<ExportFormat, { label: string; ext: string; mime: string; hint: string }> = {
  wav: { label: 'WAV', ext: 'wav', mime: 'audio/wav', hint: 'Lossless, 24-bit. Opens in every DAW.' },
  flac: { label: 'FLAC', ext: 'flac', mime: 'audio/flac', hint: 'Lossless and about half the size of WAV. Most DAWs open it.' },
  opus: { label: 'Opus', ext: 'opus', mime: 'audio/ogg', hint: 'Small (192 kb/s), for sharing and listening, not for mixing.' },
};

export function opusSupported(): boolean {
  return typeof AudioEncoder !== 'undefined' && typeof OfflineAudioContext !== 'undefined';
}

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (b: ArrayBuffer) => void; reject: (e: Error) => void }>();
function flacWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./export-worker.ts', import.meta.url), { type: 'module', name: 'jam-export' });
  worker.onmessage = (e: MessageEvent<{ id: number; out?: ArrayBuffer; error?: string }>) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    if (e.data.out) w.resolve(e.data.out); else w.reject(new Error(e.data.error ?? 'FLAC export failed'));
  };
  return worker;
}

/** Convert a stored WAV stem to the chosen format. */
export async function exportStem(wav: Blob, format: ExportFormat): Promise<Blob> {
  if (format === 'wav') return wav;
  const bytes = await wav.arrayBuffer();
  if (format === 'flac') {
    const id = ++seq;
    const out = await new Promise<ArrayBuffer>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      flacWorker().postMessage({ id, wav: bytes }, [bytes]);
    });
    return new Blob([out], { type: FORMAT_INFO.flac.mime });
  }
  const { planes, sampleRate } = decodeWav(new Uint8Array(bytes));
  const ogg = await encodeOpusFile(planes, sampleRate);
  return new Blob([ogg as BlobPart], { type: FORMAT_INFO.opus.mime });
}

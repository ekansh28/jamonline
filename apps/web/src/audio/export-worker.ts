// Off-main-thread FLAC export: WAV bytes in, FLAC bytes out (both transferred, not copied).
import { decodeWav, encodeFlac } from './flac.ts';

self.onmessage = (e: MessageEvent<{ id: number; wav: ArrayBuffer }>) => {
  const { id, wav } = e.data;
  try {
    const { planes, sampleRate, bits } = decodeWav(new Uint8Array(wav));
    const out = encodeFlac(planes, sampleRate, bits === 16 ? 16 : 24);
    (self as unknown as Worker).postMessage({ id, out: out.buffer }, [out.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};

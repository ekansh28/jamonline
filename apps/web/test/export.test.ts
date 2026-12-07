import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeFlac, decodeWav } from '../src/audio/flac.ts';
import { OggOpusWriter, OPUS_PRE_SKIP } from '../src/audio/ogg-opus.ts';
import { encodeWav } from '../src/audio/wav.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'jam-export-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

function music(frames: number, sr: number, stereoSame: boolean): Float32Array[] {
  const l = new Float32Array(frames), r = new Float32Array(frames);
  let seed = 1;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32 - 0.5);
  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    const env = i < frames / 3 ? 0 : 1; // first third is silence
    l[i] = env * (0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 331 * t) + 0.02 * rnd());
    r[i] = stereoSame ? l[i] : env * (0.3 * Math.sin(2 * Math.PI * 440 * t) + 0.02 * rnd());
  }
  return [l, r];
}

/** Decode with ffmpeg to raw little-endian ints and compare with our quantisation. */
function ffmpegInts(file: string, bits: 16 | 24): Int32Array {
  const out = join(dir, 'out.raw');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-f', bits === 16 ? 's16le' : 's32le', '-acodec', bits === 16 ? 'pcm_s16le' : 'pcm_s32le', out]);
  assert.equal(r.status, 0, String(r.stderr));
  const b = readFileSync(out);
  if (bits === 16) return Int32Array.from(new Int16Array(b.buffer, b.byteOffset, b.length / 2));
  return Int32Array.from(new Int32Array(b.buffer, b.byteOffset, b.length / 4), (x) => x >> 8);
}

for (const [bits, same, sr, frames] of [[24, false, 48000, 48000 * 3 + 123], [16, true, 44100, 44100 * 2], [24, true, 96000, 5000]] as const) {
  test(`FLAC ${bits}-bit ${same ? 'mono-in-stereo' : 'stereo'} at ${sr} Hz decodes bit-exactly in ffmpeg`, { skip: !hasFfmpeg && 'ffmpeg not installed' }, () => {
    const planes = music(frames, sr, same);
    const flac = encodeFlac(planes, sr, bits);
    const f = join(dir, `t${bits}${same}.flac`);
    writeFileSync(f, flac);
    const got = ffmpegInts(f, bits);
    const scale = bits === 16 ? 32767 : 8388607;
    assert.equal(got.length, frames * 2);
    for (let i = 0; i < frames; i++) for (let c = 0; c < 2; c++) {
      const want = Math.round(Math.max(-1, Math.min(1, planes[c][i])) * scale);
      if (got[i * 2 + c] !== want) assert.fail(`sample ${i} ch ${c}: ${got[i * 2 + c]} != ${want}`);
    }
    // Size: within 12% of ffmpeg's own FLAC encoder at its default level, and far below WAV for mono-in-stereo.
    const wavFile = join(dir, 'ref.wav'), ref = join(dir, 'ref.flac');
    writeFileSync(wavFile, encodeWav(planes, sr, bits));
    assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', wavFile, '-c:a', 'flac', ref]).status, 0);
    const refLen = readFileSync(ref).length, wavLen = readFileSync(wavFile).length;
    console.log(`  ${bits}-bit ${same ? 'mono-in-stereo' : 'stereo'}: WAV ${wavLen}, ours ${flac.length} (${(100 * flac.length / wavLen).toFixed(0)}%), ffmpeg ${refLen} (${(100 * refLen / wavLen).toFixed(0)}%)`);
    assert.ok(flac.length <= refLen * 1.12, `ours ${flac.length} vs ffmpeg ${refLen}`);
  });
}

test('WAV read-back matches what was written', () => {
  const planes = music(1000, 48000, false);
  const d = decodeWav(encodeWav(planes, 48000, 24));
  assert.equal(d.sampleRate, 48000);
  assert.equal(d.planes.length, 2);
  for (let i = 0; i < 1000; i++) assert.ok(Math.abs(d.planes[1][i] - planes[1][i]) < 1e-6);
});

test('Ogg Opus pages are valid and ffmpeg plays the right length', { skip: !hasFfmpeg && 'ffmpeg not installed' }, () => {
  const w = new OggOpusWriter(1, 48000);
  const silence20ms = new Uint8Array([0xf8, 0xff, 0xfe]); // CELT fullband 20 ms silence frame
  for (let i = 0; i < 100; i++) w.add(silence20ms, 960);
  const file = w.finish(100 * 960 - 500);
  const f = join(dir, 'x.opus');
  writeFileSync(f, file);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels:format=duration', '-of', 'json', f]);
  assert.equal(probe.status, 0, String(probe.stderr));
  const info = JSON.parse(String(probe.stdout));
  assert.equal(info.streams[0].codec_name, 'opus');
  const out = join(dir, 'x.raw');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', f, '-f', 's16le', '-ar', '48000', out]).status, 0);
  const samples = readFileSync(out).length / 2;
  assert.equal(samples, 100 * 960 - 500, `pre-skip ${OPUS_PRE_SKIP} and end trim applied`);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packPacket, unpackHeader, payloadOf, seqDiff, HEADER_BYTES, FLAG_ECHO_REQ } from '../src/net/packet.ts';
import { ClockSync } from '../src/net/clock.ts';
import { SeqTracker, InterarrivalJitter } from '../src/net/seqstats.ts';
import { mungeOpus, opusFmtp, MUSIC_OPUS } from '../src/net/sdp.ts';

test('packet header round-trips', () => {
  const payload = Uint8Array.from([9, 8, 7]);
  const buf = packPacket({ flags: FLAG_ECHO_REQ, channels: 2, frames: 120, seq: 0xfffffffe, captureMs: 1733475123456.789 }, payload);
  assert.equal(buf.byteLength, HEADER_BYTES + 3);
  const h = unpackHeader(buf)!;
  assert.deepEqual(h, { flags: FLAG_ECHO_REQ, channels: 2, frames: 120, seq: 0xfffffffe, captureMs: 1733475123456.789 });
  assert.deepEqual([...payloadOf(buf)], [9, 8, 7]);
  assert.equal(unpackHeader(new Uint8Array(4)), null);
  assert.equal(seqDiff(1, 0xffffffff), 2);
});

test('clock sync picks min-RTT sample', () => {
  let t = 1000;
  const c = new ClockSync(() => t);
  // true offset +500. Asymmetric slow sample first, then a fast symmetric one.
  c.add(0, 500 + 80, 100); // rtt 100, request leg 80 → est offset 530
  assert.equal(c.offset, 530);
  c.add(200, 500 + 205, 210); // rtt 10, est offset 500
  assert.ok(Math.abs(c.offset - 515) < 1e-9); // blended halfway
  c.add(300, 500 + 302, 304);
  c.add(400, 500 + 402, 404);
  for (let i = 0; i < 10; i++) c.add(500, 500 + 502, 504);
  assert.ok(Math.abs(c.offset - 500) < 1);
  assert.equal(c.rtt, 4);
  t = 2000;
  assert.ok(Math.abs(c.serverNow() - 2500) < 1);
});

test('seq tracker counts loss, late arrival, wrap', () => {
  const s = new SeqTracker();
  assert.equal(s.push(0xfffffffe), 0);
  assert.equal(s.push(0xffffffff), 0);
  assert.equal(s.push(2), 2); // 0 and 1 missing
  assert.equal(s.lost, 2);
  assert.equal(s.push(1), -1); // late
  assert.equal(s.lost, 1);
  assert.equal(s.late, 1);
  assert.ok(s.lossPct() > 0);
});

test('interarrival jitter grows with variable transit', () => {
  const j = new InterarrivalJitter();
  for (let i = 0; i < 100; i++) j.push(i * 5, i * 5 + 20);
  assert.equal(j.jitter, 0);
  for (let i = 0; i < 200; i++) j.push(i * 5, i * 5 + 20 + (i % 2 ? 4 : 0));
  assert.ok(j.jitter > 3 && j.jitter < 4.1);
});

const CHROME_OFFER = [
  'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0 1',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63 9', 'c=IN IP4 0.0.0.0', 'a=mid:0',
  'a=rtpmap:111 opus/48000/2', 'a=rtcp-fb:111 transport-cc', 'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:63 red/48000/2', 'a=rtpmap:9 G722/8000',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'a=mid:1', '',
].join('\r\n');

test('opus munging sets music params, ptime, keeps other sections', () => {
  const out = mungeOpus(CHROME_OFFER, MUSIC_OPUS);
  const f = opusFmtp(out);
  assert.equal(f.stereo, '1');
  assert.equal(f['sprop-stereo'], '1');
  assert.equal(f.minptime, '10');
  assert.equal(f.maxaveragebitrate, '192000');
  assert.equal(f.useinbandfec, '1');
  assert.equal(f.usedtx, '0');
  assert.match(out, /a=fmtp:111 [^\r]*\r\na=rtpmap:63/);
  const audio = out.split('m=application')[0];
  assert.match(audio, /a=ptime:10\r\n$/);
  assert.match(out, /m=application 9 UDP\/DTLS\/SCTP webrtc-datachannel\r\na=mid:1\r\n$/);
  assert.equal(mungeOpus(out, MUSIC_OPUS), out, 'idempotent');
  assert.equal(mungeOpus('v=0\r\n', MUSIC_OPUS), 'v=0\r\n');
});

test('clock sync drops samples older than the max age so slow re-syncs still track drift', () => {
  let t = 0;
  const c = new ClockSync(() => t, 16, 60_000);
  c.add(0, 1000 + 1, 2); // very good sample (rtt 2), offset 1000
  assert.equal(c.offset, 1000);
  // 2 minutes later the clocks have drifted by 5 ms; the new samples have worse RTT
  for (let i = 0; i < 6; i++) c.add(120_000 + i, 120_000 + i + 1005 + 10, 120_000 + i + 20);
  assert.equal(c.rtt, 20); // the old rtt-2 sample aged out
  assert.ok(Math.abs(c.offset - 1005) < 0.5, String(c.offset));
});

test('redundant packets carry the previous frame and strip back to plain', async () => {
  const { packRed, splitPayload, stripRed, FLAG_RED } = await import('../src/net/packet.ts');
  const h = { flags: 0, channels: 2, frames: 240, seq: 7, captureMs: 1234.5 };
  const cur = new Uint8Array([1, 2, 3]), prev = new Uint8Array([9, 8]);
  const red = packRed(h, cur, prev);
  const hh = unpackHeader(red)!;
  assert.equal(hh.flags & FLAG_RED, FLAG_RED);
  assert.equal(hh.seq, 7);
  const parts = splitPayload(red, hh.flags)!;
  assert.deepEqual([...parts.primary], [1, 2, 3]);
  assert.deepEqual([...parts.prev!], [9, 8]);
  const plain = stripRed(red.slice().buffer as ArrayBuffer);
  const ph = unpackHeader(plain)!;
  assert.equal(ph.flags & FLAG_RED, 0);
  assert.equal(ph.captureMs, 1234.5);
  assert.deepEqual([...payloadOf(plain)], [1, 2, 3]);
  // a truncated redundant packet is rejected, not misread
  assert.equal(splitPayload(red.subarray(0, HEADER_BYTES + 3), hh.flags), null);
});

// Connection statistics from RTCPeerConnection.getStats(), normalised for the UI.
import type { TransportKind } from '@jam/protocol';

export interface LinkStats {
  at: number;
  /** Transport the remote is currently sending us. */
  recvTransport: TransportKind | null;
  /** ICE round-trip time on the selected candidate pair (network only, not audio latency). */
  rttMs: number | null;
  jitterMs: number | null;
  lossPct: number | null;
  /** Receive-side jitter buffer delay (browser NetEq for 'track', our worklet for 'codec'). */
  jitterBufferMs: number | null;
  concealedPct: number | null;
  /** Estimated one-way delay capture→arrival (codec transport only; ± clock sync error). */
  oneWayMs: number | null;
  underruns: number | null;
  driftPpm: number | null;
  relayed: boolean | null;
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  protocol: string | null;
  sendKbps: number | null;
  recvKbps: number | null;
}

export function emptyStats(): LinkStats {
  return {
    at: performance.now(), recvTransport: null, rttMs: null, jitterMs: null, lossPct: null, jitterBufferMs: null,
    concealedPct: null, oneWayMs: null, underruns: null, driftPpm: null, relayed: null, localCandidateType: null,
    remoteCandidateType: null, protocol: null, sendKbps: null, recvKbps: null,
  };
}

interface Prev { at: number; bytesSent: number; bytesRecv: number; lost: number; recv: number; jbDelay: number; jbCount: number; concealed: number; samples: number }

/** Poll once. Pass the returned `prev` back on the next call for rate/delta metrics. */
export async function pollPcStats(pc: RTCPeerConnection, prev?: Prev): Promise<{ stats: LinkStats; prev: Prev }> {
  const report = await pc.getStats();
  const s = emptyStats();
  const now = performance.now();
  let pairId: string | undefined;
  report.forEach((r: any) => { if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId; });
  let pair: any;
  report.forEach((r: any) => {
    if (r.type === 'candidate-pair' && (r.id === pairId || (!pairId && r.nominated && r.state === 'succeeded'))) pair = r;
  });
  let bytesSent = 0, bytesRecv = 0;
  if (pair) {
    if (typeof pair.currentRoundTripTime === 'number') s.rttMs = pair.currentRoundTripTime * 1000;
    bytesSent = pair.bytesSent ?? 0;
    bytesRecv = pair.bytesReceived ?? 0;
    const lc: any = report.get(pair.localCandidateId);
    const rc: any = report.get(pair.remoteCandidateId);
    s.localCandidateType = lc?.candidateType ?? null;
    s.remoteCandidateType = rc?.candidateType ?? null;
    s.protocol = lc?.relayProtocol ?? lc?.protocol ?? null;
    s.relayed = s.localCandidateType === 'relay' || s.remoteCandidateType === 'relay';
  }
  let lost = 0, recv = 0, jbDelay = 0, jbCount = 0, concealed = 0, samples = 0;
  report.forEach((r: any) => {
    if (r.type === 'inbound-rtp' && r.kind === 'audio') {
      lost += r.packetsLost ?? 0;
      recv += r.packetsReceived ?? 0;
      jbDelay += r.jitterBufferDelay ?? 0;
      jbCount += r.jitterBufferEmittedCount ?? 0;
      concealed += r.concealedSamples ?? 0;
      samples += r.totalSamplesReceived ?? 0;
      if (typeof r.jitter === 'number') s.jitterMs = r.jitter * 1000;
    }
  });
  const p: Prev = { at: now, bytesSent, bytesRecv, lost, recv, jbDelay, jbCount, concealed, samples };
  if (prev) {
    const dt = (now - prev.at) / 1000;
    if (dt > 0) {
      s.sendKbps = ((bytesSent - prev.bytesSent) * 8) / 1000 / dt;
      s.recvKbps = ((bytesRecv - prev.bytesRecv) * 8) / 1000 / dt;
    }
    const dl = lost - prev.lost, dr = recv - prev.recv;
    if (dl + dr > 0) s.lossPct = (100 * Math.max(0, dl)) / (dl + dr);
    const dc = jbCount - prev.jbCount;
    if (dc > 0) s.jitterBufferMs = ((jbDelay - prev.jbDelay) / dc) * 1000;
    const ds = samples - prev.samples;
    if (ds > 0) s.concealedPct = (100 * (concealed - prev.concealed)) / ds;
  }
  return { stats: s, prev: p };
}

export type Quality = 'excellent' | 'good' | 'noticeable' | 'difficult' | 'unknown';

/** Grade an *estimated end-to-end* latency in ms (not RTT). Thresholds per product brief. */
export function gradeLatency(ms: number | null): Quality {
  if (ms === null || !Number.isFinite(ms)) return 'unknown';
  if (ms <= 20) return 'excellent';
  if (ms <= 35) return 'good';
  if (ms <= 50) return 'noticeable';
  return 'difficult';
}

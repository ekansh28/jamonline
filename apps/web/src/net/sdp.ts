// SDP munging for music-grade Opus over WebRTC audio tracks (Transport A). Pure module.
//
// What libwebrtc actually honours (modules/audio_coding/codecs/opus/audio_encoder_opus.cc, checked 2026-12):
//  - frame length comes from a=ptime: the smallest supported length >= ptime, supported = {10,20,40,60(,120)} ms.
//    So 10 ms is the floor for a WebRTC audio track; 2.5/5 ms frames are NOT reachable this way.
//  - stereo=1 → 2-channel encoder and the "audio" (music) application instead of "voip".
//  - maxaveragebitrate is parsed and clamped; cbr=1 and useinbandfec=1 toggle CBR and in-band FEC.
//  - minptime/maxptime only matter for audio network adaptation (ANA), which we leave off.
// fmtp parameters describe what the *receiver* wants, so both sides munge their local and remote descriptions.

export interface OpusParams {
  stereo: boolean;
  maxAverageBitrate: number; // bps, 6000..510000
  fec: boolean;
  cbr: boolean;
  dtx: boolean;
  ptimeMs: number; // 10 is the practical minimum in libwebrtc
}

export const MUSIC_OPUS: OpusParams = { stereo: true, maxAverageBitrate: 192000, fec: true, cbr: false, dtx: false, ptimeMs: 10 };

export function findOpusPayloadType(sdp: string): string | null {
  const m = /a=rtpmap:(\d+) opus\/48000(?:\/2)?/i.exec(sdp);
  return m ? m[1] : null;
}

export function mungeOpus(sdp: string, p: OpusParams): string {
  const pt = findOpusPayloadType(sdp);
  if (!pt) return sdp;
  const nl = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);
  const want: Record<string, string> = {
    stereo: p.stereo ? '1' : '0',
    'sprop-stereo': p.stereo ? '1' : '0',
    maxaveragebitrate: String(Math.max(6000, Math.min(510000, Math.round(p.maxAverageBitrate)))),
    useinbandfec: p.fec ? '1' : '0',
    cbr: p.cbr ? '1' : '0',
    usedtx: p.dtx ? '1' : '0',
    maxplaybackrate: '48000',
    'sprop-maxcapturerate': '48000',
  };

  // Find the audio m-section containing the opus rtpmap.
  let start = -1, end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('m=')) {
      if (start >= 0) { end = i; break; }
      if (lines[i].startsWith('m=audio')) {
        // confirm this section has opus
        let j = i + 1;
        let has = false;
        for (; j < lines.length && !lines[j].startsWith('m='); j++) if (lines[j].startsWith(`a=rtpmap:${pt} `)) has = true;
        if (has) start = i;
        else i = j - 1;
      }
    }
  }
  if (start < 0) return sdp;

  const section = lines.slice(start, end);
  const fmtpIdx = section.findIndex((l) => l.startsWith(`a=fmtp:${pt} `));
  if (fmtpIdx >= 0) {
    const params = new Map<string, string>();
    for (const kv of section[fmtpIdx].slice(`a=fmtp:${pt} `.length).split(';')) {
      const [k, v] = kv.trim().split('=');
      if (k) params.set(k, v ?? '');
    }
    for (const [k, v] of Object.entries(want)) params.set(k, v);
    section[fmtpIdx] = `a=fmtp:${pt} ` + [...params].map(([k, v]) => `${k}=${v}`).join(';');
  } else {
    const rtpIdx = section.findIndex((l) => l.startsWith(`a=rtpmap:${pt} `));
    section.splice(rtpIdx + 1, 0, `a=fmtp:${pt} ` + Object.entries(want).map(([k, v]) => `${k}=${v}`).join(';'));
  }

  const ptimeIdx = section.findIndex((l) => l.startsWith('a=ptime:'));
  const ptimeLine = `a=ptime:${p.ptimeMs}`;
  if (ptimeIdx >= 0) section[ptimeIdx] = ptimeLine;
  else {
    // keep trailing empty line (SDP ends with CRLF) outside the section body
    let insertAt = section.length;
    while (insertAt > 0 && section[insertAt - 1] === '') insertAt--;
    section.splice(insertAt, 0, ptimeLine);
  }

  return [...lines.slice(0, start), ...section, ...lines.slice(end)].join(nl);
}

/** Extract the fmtp parameters for opus (useful for tests and diagnostics). */
export function opusFmtp(sdp: string): Record<string, string> {
  const pt = findOpusPayloadType(sdp);
  if (!pt) return {};
  const m = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`).exec(sdp);
  const out: Record<string, string> = {};
  if (m) for (const kv of m[1].split(';')) { const [k, v] = kv.trim().split('='); if (k) out[k] = v ?? ''; }
  return out;
}

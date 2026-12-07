// Listener broadcast tree, client side: forwards the broadcast stream's packets, unchanged, to this
// listener's children. No decoding or encoding, so a relay costs almost no CPU.
import type { PacketSource } from './peer.ts';
import { stripRed } from './packet.ts';

/** Same limit as the codec sender: a congested child drops packets instead of queueing stale audio. */
const MAX_BUFFERED_BYTES = 8 * 1024;

export class PacketFanout implements PacketSource {
  private readonly channels = new Set<RTCDataChannel>();
  private readonly redOk = new Set<RTCDataChannel>();
  forwarded = 0;
  dropped = 0;

  addChannel(dc: RTCDataChannel, red = false) { dc.binaryType = 'arraybuffer'; this.channels.add(dc); if (red) this.redOk.add(dc); else this.redOk.delete(dc); }
  removeChannel(dc: RTCDataChannel) { this.channels.delete(dc); this.redOk.delete(dc); }
  get size() { return this.channels.size; }

  send(buf: ArrayBuffer) {
    let plain: ArrayBuffer | null = null;
    for (const dc of this.channels) {
      if (dc.readyState !== 'open') continue;
      if (dc.bufferedAmount > MAX_BUFFERED_BYTES) { this.dropped++; continue; }
      const out = this.redOk.has(dc) ? buf : (plain ??= stripRed(buf));
      try { dc.send(out); this.forwarded++; } catch { this.dropped++; }
    }
  }

  close() { this.channels.clear(); }
}

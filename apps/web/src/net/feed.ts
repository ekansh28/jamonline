// Listener broadcast tree, client side: forwards the broadcast stream's packets, unchanged, to this
// listener's children. No decoding or encoding, so a relay costs almost no CPU.
import type { PacketSource } from './peer.ts';

/** Same limit as the codec sender: a congested child drops packets instead of queueing stale audio. */
const MAX_BUFFERED_BYTES = 8 * 1024;

export class PacketFanout implements PacketSource {
  private readonly channels = new Set<RTCDataChannel>();
  forwarded = 0;
  dropped = 0;

  addChannel(dc: RTCDataChannel) { dc.binaryType = 'arraybuffer'; this.channels.add(dc); }
  removeChannel(dc: RTCDataChannel) { this.channels.delete(dc); }
  get size() { return this.channels.size; }

  send(buf: ArrayBuffer) {
    for (const dc of this.channels) {
      if (dc.readyState !== 'open') continue;
      if (dc.bufferedAmount > MAX_BUFFERED_BYTES) { this.dropped++; continue; }
      try { dc.send(buf); this.forwarded++; } catch { this.dropped++; }
    }
  }

  close() { this.channels.clear(); }
}

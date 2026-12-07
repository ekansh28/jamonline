// Listener broadcast tree planning. Pure module (no Workers APIs) so it is unit-testable in Node.

/** What a client can do with the broadcast stream: decode = can listen through the tree,
 *  encode = can be the mix node. Reported once in the WebSocket URL. */
export interface FeedCaps { decode: boolean; encode: boolean }

export interface FeedNode { id: string; joinSeq: number; caps: FeedCaps; up: string | null | undefined; mix: boolean }
export interface FeedAssignment { up: string | null; mix: boolean }

/**
 * Broadcast tree for listeners. One listener that can encode becomes the mix node: it gets every
 * musician directly, mixes them and sends one stream on. Every other listener that can decode gets
 * that stream from a parent listener and forwards it to at most `fanout` others. Musicians' upload
 * therefore no longer grows with the audience. Existing parent links are kept when still valid, so a
 * leave only re-homes the leaver's children. Listeners that cannot decode get audio straight from
 * the musicians (up = null), as before. Pure: same input, same output.
 */
export function assignFeed(nodes: FeedNode[], fanout: number): Map<string, FeedAssignment> {
  const out = new Map<string, FeedAssignment>();
  const byAge = [...nodes].sort((a, b) => a.joinSeq - b.joinSeq);
  const mix = byAge.find((n) => n.mix && n.caps.decode && n.caps.encode) ?? byAge.find((n) => n.caps.decode && n.caps.encode);
  if (!mix) {
    for (const n of byAge) out.set(n.id, { up: null, mix: false });
    return out;
  }
  out.set(mix.id, { up: null, mix: true });
  const depth = new Map<string, number>([[mix.id, 0]]);
  const kids = new Map<string, number>([[mix.id, 0]]);
  const place = (n: FeedNode, parent: string) => {
    out.set(n.id, { up: parent, mix: false });
    depth.set(n.id, depth.get(parent)! + 1);
    kids.set(parent, kids.get(parent)! + 1);
    kids.set(n.id, 0);
  };
  let pending = byAge.filter((n) => n !== mix && n.caps.decode);
  for (const n of byAge) if (n !== mix && !n.caps.decode) out.set(n.id, { up: null, mix: false });
  // Pass 1: keep existing parents that are still in the tree and not over the fan-out.
  for (let progress = true; progress;) {
    progress = false;
    pending = pending.filter((n) => {
      if (typeof n.up === 'string' && depth.has(n.up) && kids.get(n.up)! < fanout) { place(n, n.up); progress = true; return false; }
      return true;
    });
  }
  // Pass 2: everyone else goes under the shallowest node with a free slot (oldest first on ties).
  const order = [mix.id];
  for (const n of byAge) if (depth.has(n.id) && n !== mix) order.push(n.id);
  for (const n of pending) {
    let best: string | null = null;
    for (const id of order) if (kids.get(id)! < fanout && (best === null || depth.get(id)! < depth.get(best)!)) best = id;
    place(n, best!);
    order.push(n.id);
  }
  return out;
}

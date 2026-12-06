import type { Instrument, PublicUser, Region } from '@jam/protocol';
import type { UserRow } from './rows.ts';
import { toPublicUser } from './users.ts';

// ---------- Network-compatibility model ----------
// Coarse region-distance classes, used as a proxy for one-way-ish round trip time between two players
// (public internet, typical last-mile included). Assumed RTT bands:
//   0 = same region            ~ 10-40 ms   (comfortable for live jamming)
//   1 = neighbouring regions    ~ 40-90 ms   (playable for slower grooves / with practice)
//   2 = cross-continent         ~ 90-160 ms  (studio/interval modes recommended)
//   3 = far side of the planet  ~ 160+ ms    (interval mode only)
// The matrix is symmetric; values are deliberately conservative.
const R = ['na-east', 'na-west', 'sa', 'eu-west', 'eu-central', 'ap-south', 'ap-east', 'oceania', 'africa'] as const;
const M: number[][] = [
  //   nae naw sa euw euc aps ape oce afr
  /* na-east    */ [0, 1, 1, 2, 2, 3, 3, 3, 3],
  /* na-west    */ [1, 0, 2, 2, 2, 3, 2, 2, 3],
  /* sa         */ [1, 2, 0, 2, 2, 3, 3, 3, 3],
  /* eu-west    */ [2, 2, 2, 0, 1, 2, 3, 3, 2],
  /* eu-central */ [2, 2, 2, 1, 0, 2, 3, 3, 2],
  /* ap-south   */ [3, 3, 3, 2, 2, 0, 1, 2, 2],
  /* ap-east    */ [3, 2, 3, 3, 3, 1, 0, 1, 3],
  /* oceania    */ [3, 2, 3, 3, 3, 2, 1, 0, 3],
  /* africa     */ [3, 3, 3, 2, 2, 2, 3, 3, 0],
];
const RTT_TEXT = ['under ~40 ms', '~40-90 ms', '~90-160 ms', 'over ~160 ms'];
const NET_SCORE = [1, 0.6, 0.25, 0];

/** Region distance class 0..3, or -1 when either region is unknown/hidden. */
export function regionDistance(a: Region | null, b: Region | null): number {
  if (!a || !b) return -1;
  const i = R.indexOf(a), j = R.indexOf(b);
  return i < 0 || j < 0 ? -1 : M[i][j];
}

const SKILL_ORDER = ['beginner', 'intermediate', 'advanced', 'pro'];
const STOP = new Set(['the', 'and', 'or', 'to', 'at', 'on', 'in', 'any', 'of', 'a', 'an', 'my', 'i', 'am', 'utc', 'time']);

function tokens(s: string): Set<string> {
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !STOP.has(t)));
}

function list(xs: string[]): string {
  return xs.length <= 2 ? xs.join(' and ') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
}

export interface RadarMatch { user: PublicUser; score: number; reasons: string[]; regionDistance: number }

/** Score candidate `c` for viewer `me`. Weights: network 35, genres 25, instruments 20, skill 10, availability 10. */
export function scoreMatch(me: UserRow, c: UserRow): RadarMatch {
  const mine = toPublicUser({ ...me, show_region: 1 });
  const them = toPublicUser(c); // respects their showRegion
  const reasons: string[] = [];
  let score = 0;

  const dist = regionDistance(mine.region, them.region);
  if (dist >= 0) {
    score += 35 * NET_SCORE[dist];
    reasons.push(dist === 0 ? `Same region (${RTT_TEXT[0]} round trip)` : `Estimated round trip ${RTT_TEXT[dist]}`);
  } else {
    score += 35 * 0.2; // unknown: assume cross-continent-ish, but do not reveal anything
  }

  const g = them.genres.filter((x) => mine.genres.includes(x));
  const gUnion = new Set([...them.genres, ...mine.genres]).size;
  if (gUnion) score += 25 * (g.length / gUnion);
  if (g.length) reasons.push(`Shares ${g.length === 1 ? 'a genre' : g.length + ' genres'}: ${list(g)}`);

  if (them.instruments.length) {
    const complementary = them.instruments.filter((i: Instrument) => !mine.instruments.includes(i));
    const frac = complementary.length / them.instruments.length;
    score += 20 * (mine.instruments.length ? 0.2 + 0.8 * frac : 0.6);
    if (complementary.length && mine.instruments.length) reasons.push(`Plays ${list(complementary)}, which complements your ${list(mine.instruments)}`);
    else if (!complementary.length && mine.instruments.length) reasons.push(`Also plays ${list(them.instruments)}`);
  }

  if (mine.skill && them.skill) {
    const d = Math.abs(SKILL_ORDER.indexOf(mine.skill) - SKILL_ORDER.indexOf(them.skill));
    score += 10 * (1 - d / 3);
    if (d === 0) reasons.push('Same skill level');
    else if (d === 1) reasons.push('Similar skill level');
  } else {
    score += 5;
  }

  const a = tokens(mine.availability), b = tokens(them.availability);
  if (a.size && b.size) {
    const common = [...a].filter((t) => b.has(t));
    score += 10 * (common.length / new Set([...a, ...b]).size);
    if (common.length) reasons.push(`Overlapping availability: ${list(common.slice(0, 4))}`);
  }

  if (them.lookingForBand) reasons.push('Looking for a band');
  return { user: them, score: Math.round(score), reasons, regionDistance: dist };
}

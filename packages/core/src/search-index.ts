/**
 * In-memory indexes built lazily from a snapshot's tracks:
 *
 * - SearchIndex: a word dictionary with posting lists, so free-text search only
 *   looks at tracks that can match, plus typo tolerance ("deadmua" finds
 *   deadmau5, "aphex twinn" finds Aphex Twin) when a word matches nothing.
 *   Pre-normalised fields make artist/genre/label filters cheap.
 * - MixIndex: tracks bucketed by Camelot key and sorted by BPM, so "what mixes
 *   well after this" visits only harmonically and tempo compatible tracks, and
 *   each track's ranked neighbour list is remembered.
 */
import { camelotCode, harmonicMove, harmonicScore, tempoDistance, type CamelotKey, type HarmonicMove } from './keys.js';
import { normalise } from './engine.js';
import type { Track } from './library.js';

// ------------------------------------------------------------------ search

/** Edit distance with adjacent transpositions (Damerau, optimal string alignment), stopping early past `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  if (a === b) return 0;
  const n = b.length;
  let prev2 = new Array<number>(n + 1).fill(0);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let cur = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, cur] = [prev, cur, prev2];
  }
  return prev[n]!;
}

/** How many typos a word of this length may have. */
export function typoBudget(len: number): number {
  return len >= 8 ? 2 : len >= 4 ? 1 : 0;
}

export interface TokenMatch {
  /** Track positions (ascending) that contain the token. */
  hits: Uint32Array;
  /** The dictionary word a typo was corrected to, when no exact match existed. */
  correctedTo: string | null;
}

export class SearchIndex {
  /** Pre-normalised fields, by track position. */
  readonly title: string[];
  readonly artist: string[];
  readonly remixer: string[];
  readonly genre: string[];
  readonly label: string[];
  readonly color: string[];
  readonly tags: string[][];
  private readonly words: string[];
  private readonly postings: Uint32Array[];
  private readonly tokenCache = new Map<string, TokenMatch>();

  constructor(readonly tracks: readonly Track[]) {
    const n = tracks.length;
    this.title = new Array(n);
    this.artist = new Array(n);
    this.remixer = new Array(n);
    this.genre = new Array(n);
    this.label = new Array(n);
    this.color = new Array(n);
    this.tags = new Array(n);
    const byWord = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const t = tracks[i]!;
      this.title[i] = normalise(t.title);
      this.artist[i] = normalise(t.artist);
      this.remixer[i] = normalise(t.remixer);
      this.genre[i] = normalise(t.genre);
      this.label[i] = normalise(t.label);
      this.color[i] = normalise(t.color ?? '');
      this.tags[i] = t.myTags.map(normalise);
      for (const w of t._text.split(/[\s\u0001]+/)) {
        if (!w) continue;
        const list = byWord.get(w);
        if (!list) byWord.set(w, [i]);
        else if (list[list.length - 1] !== i) list.push(i);
      }
    }
    this.words = [...byWord.keys()];
    this.postings = this.words.map((w) => Uint32Array.from(byWord.get(w)!));
  }

  /**
   * Tracks whose text contains `token` (same rule as a substring search over
   * the whole text). With `fuzzy`, falls back to the closest dictionary words
   * when nothing contains it.
   */
  match(token: string, fuzzy: boolean): TokenMatch {
    const key = `${fuzzy ? 1 : 0}${token}`;
    const hit = this.tokenCache.get(key);
    if (hit) return hit;
    let lists: Uint32Array[] = [];
    for (let i = 0; i < this.words.length; i++) if (this.words[i]!.includes(token)) lists.push(this.postings[i]!);
    let correctedTo: string | null = null;
    if (!lists.length && fuzzy) {
      const max = typoBudget(token.length);
      if (max > 0) {
        let best = max + 1;
        let bestLists: Uint32Array[] = [];
        let bestWord: string | null = null;
        let bestCount = -1;
        for (let i = 0; i < this.words.length; i++) {
          const w = this.words[i]!;
          // Whole word, or the start of a longer word (typing "deadmua" for "deadmau5").
          let d = editDistance(token, w, max);
          if (d > max && w.length > token.length) d = editDistance(token, w.slice(0, token.length), max) + 0.5;
          if (d > max) continue;
          const count = this.postings[i]!.length;
          if (d < best) {
            best = d;
            bestLists = [this.postings[i]!];
            bestWord = w;
            bestCount = count;
          } else if (d === best) {
            bestLists.push(this.postings[i]!);
            if (count > bestCount) {
              bestWord = w;
              bestCount = count;
            }
          }
        }
        lists = bestLists;
        correctedTo = bestWord;
      }
    }
    const result: TokenMatch = { hits: union(lists), correctedTo };
    if (this.tokenCache.size > 2000) this.tokenCache.clear();
    this.tokenCache.set(key, result);
    return result;
  }
}

function union(lists: Uint32Array[]): Uint32Array {
  if (lists.length === 0) return new Uint32Array(0);
  if (lists.length === 1) return lists[0]!;
  let total = 0;
  for (const l of lists) total += l.length;
  const all = new Uint32Array(total);
  let o = 0;
  for (const l of lists) {
    all.set(l, o);
    o += l.length;
  }
  all.sort();
  let w = 0;
  for (let i = 0; i < all.length; i++) if (i === 0 || all[i] !== all[i - 1]) all[w++] = all[i]!;
  return all.subarray(0, w);
}

/** Intersection of ascending lists. */
export function intersect(a: Uint32Array, b: Uint32Array): Uint32Array {
  const out = new Uint32Array(Math.min(a.length, b.length));
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < a.length && j < b.length) {
    if (a[i]! < b[j]!) i++;
    else if (a[i]! > b[j]!) j++;
    else {
      out[k++] = a[i]!;
      i++;
      j++;
    }
  }
  return out.subarray(0, k);
}

// ------------------------------------------------------------------ mix graph

export interface Neighbour {
  t: Track;
  score: number;
  move: HarmonicMove | null;
  shift: number;
}

interface Bucket {
  key: CamelotKey | null;
  bpms: Float64Array;
  /** Library positions, parallel to bpms. */
  pos: Uint32Array;
}

export class MixIndex {
  private readonly buckets: Bucket[] = [];
  private readonly genre: string[];
  private readonly memo = new Map<string, Neighbour[]>();

  constructor(private readonly tracks: readonly Track[]) {
    const raw = new Map<string, number[]>();
    this.genre = new Array(tracks.length);
    tracks.forEach((t, i) => {
      if (t.isSample || !t.bpm) return;
      const k = camelotCode(t._key) ?? '?';
      const list = raw.get(k);
      if (list) list.push(i);
      else raw.set(k, [i]);
      this.genre[i] = t.genre ? normalise(t.genre) : '';
    });
    for (const [k, list] of raw) {
      list.sort((a, b) => tracks[a]!.bpm - tracks[b]!.bpm);
      this.buckets.push({ key: k === '?' ? null : tracks[list[0]!]!._key, bpms: Float64Array.from(list.map((i) => tracks[i]!.bpm)), pos: Uint32Array.from(list) });
    }
  }

  /**
   * Every track that mixes after `from` (harmonic score > 0, within the tempo
   * shift), best first, ties in library order. Remembered per track/options.
   */
  neighbours(from: Track, maxShift: number, energy: 'up' | 'down' | 'same' | undefined): Neighbour[] {
    const key = `${from.id}\u0001${maxShift}\u0001${energy ?? ''}`;
    const hit = this.memo.get(key);
    if (hit) return hit;
    const a = from.bpm;
    const out: Neighbour[] = [];
    if (a) {
      const s = maxShift / 100;
      // b, 2b or b/2 within ±s of a  ⇔  b in [a(1-s), a(1+s)], [a(1-s)/2, a(1+s)/2] or [2a(1-s), 2a(1+s)]
      const ranges = [[a * (1 - s), a * (1 + s)], [(a * (1 - s)) / 2, (a * (1 + s)) / 2], [2 * a * (1 - s), 2 * a * (1 + s)]] as const;
      const fromGenre = from.genre ? normalise(from.genre) : '';
      const cand: number[] = [];
      const hOf = new Map<number, { h: number; move: HarmonicMove | null }>();
      for (const bucket of this.buckets) {
        const h = harmonicScore(from._key, bucket.key);
        if (h === 0) continue;
        const move = harmonicMove(from._key, bucket.key);
        for (const [lo, hi] of ranges) {
          for (let i = lowerBound(bucket.bpms, lo - 1e-9); i < bucket.bpms.length && bucket.bpms[i]! <= hi + 1e-9; i++) {
            const p = bucket.pos[i]!;
            if (!hOf.has(p)) {
              hOf.set(p, { h, move });
              cand.push(p);
            }
          }
        }
      }
      cand.sort((x, y) => x - y); // library order, so equal scores keep it
      for (const p of cand) {
        const t = this.tracks[p]!;
        if (t === from) continue;
        const shift = tempoDistance(a, t.bpm);
        if (shift > maxShift) continue;
        const { h, move } = hOf.get(p)!;
        let score = h * 0.6 + (1 - shift / maxShift) * 0.3 + (t.rating / 5) * 0.1;
        if (fromGenre && this.genre[p] && fromGenre === this.genre[p]) score += 0.05;
        if (energy === 'up') score += t.bpm >= a ? 0.05 : -0.05;
        if (energy === 'down') score += t.bpm <= a ? 0.05 : -0.05;
        out.push({ t, score: Math.round(score * 1000) / 1000, move, shift });
      }
      // Stable sort by the rounded score (what callers see), ties in library order.
      out.sort((x, y) => y.score - x.score);
    }
    if (this.memo.size > 20000) this.memo.clear();
    this.memo.set(key, out);
    return out;
  }
}

function lowerBound(arr: Float64Array, v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export type { CamelotKey };

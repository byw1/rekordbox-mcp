/**
 * Getting from one track to another: transition paths ("someone asked for X,
 * how do I get there in 3 tracks?") and plain-language explanations of why
 * two tracks mix well, for DJs who want to learn the theory.
 */
import { DjBrain, matchedBpm, scoreTransition, transitionValue, type TransitionScore } from './dj.js';
import { harmonicMove, tempoDistance, type CamelotKey } from './keys.js';
import type { Track } from './library.js';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * Smallest number of one-step harmonic moves (±1 around the Camelot wheel, or
 * switching between minor and major) to get from key `a` to key `b`.
 */
export function keySteps(a: CamelotKey | null, b: CamelotKey | null): number | null {
  if (!a || !b) return null;
  const d = Math.abs(a.number - b.number) % 12;
  return Math.min(d, 12 - d) + (a.letter === b.letter ? 0 : 1);
}

export interface PathOptions {
  /** Tracks to route through */
  pool: readonly Track[];
  /** Exact number of tracks in between; default: try 1 to maxSteps */
  steps?: number;
  /** Most tracks in between when steps is not set (default 4) */
  maxSteps?: number;
  maxTempoShiftPct?: number;
  excludeIds?: Set<string>;
  beamWidth?: number;
  /** How many alternative routes to return (default 3) */
  limit?: number;
}

export interface TrackPath {
  /** from, the tracks in between, then to */
  tracks: Track[];
  /** One per transition (tracks.length − 1) */
  transitions: TransitionScore[];
  /** 0–100: how smooth the whole route is */
  smoothness: number;
  warnings: string[];
}

interface PathState {
  seq: Track[];
  used: Set<string>;
  total: number;
}

/**
 * Finds the smoothest routes from `from` to `to` through the pool: each hop
 * mixes harmonically and in tempo, and the route walks key, tempo and energy
 * steadily toward the destination.
 */
export function findPath(brain: DjBrain, from: Track, to: Track, opts: PathOptions): TrackPath[] {
  const max = opts.maxTempoShiftPct ?? 6;
  const limit = opts.limit ?? 3;
  const width = opts.beamWidth ?? 12;
  const exclude = opts.excludeIds ?? new Set<string>();

  const results: TrackPath[] = [];
  const direct = scoreTransition(brain, from, to, { maxTempoShiftPct: max });
  if (direct && (opts.steps === undefined || opts.steps === 0)) {
    results.push({ tracks: [from, to], transitions: [direct], smoothness: Math.round(direct.score * 100), warnings: [] });
  }
  if (opts.steps === 0) return results;

  // Only tracks whose tempo sits between the two ends (with some slack) can be on a sensible route.
  const toBpm = matchedBpm(from.bpm, to.bpm);
  const lo = Math.min(from.bpm, toBpm) * (1 - Math.max(max, 4) / 100 - 0.04);
  const hi = Math.max(from.bpm, toBpm) * (1 + Math.max(max, 4) / 100 + 0.04);
  const inBand = (t: Track): boolean => {
    const b = matchedBpm(from.bpm, t.bpm);
    return b >= lo && b <= hi;
  };
  const pool = opts.pool.filter((t) => !t.isSample && t.bpm > 0 && t.id !== from.id && t.id !== to.id && !exclude.has(t.id) && inBand(t));

  const eFrom = brain.energy(from).level;
  const eTo = brain.energy(to).level;
  const stepCounts = opts.steps !== undefined ? [opts.steps] : Array.from({ length: Math.max(1, opts.maxSteps ?? 4) }, (_, i) => i + 1);

  for (const k of stepCounts) {
    let beam: PathState[] = [{ seq: [from], used: new Set([from.id]), total: 0 }];
    for (let i = 1; i <= k && beam.length; i++) {
      const p = i / (k + 1);
      const wantBpm = from.bpm + (toBpm - from.bpm) * p;
      const wantE = eFrom + (eTo - eFrom) * p;
      const children: PathState[] = [];
      for (const st of beam) {
        const cur = st.seq[st.seq.length - 1]!;
        const curSteps = keySteps(cur._key, to._key);
        const top: Array<{ t: Track; s: number }> = [];
        for (const t of pool) {
          if (st.used.has(t.id)) continue;
          const v = transitionValue(brain, cur, t, max, wantE - brain.energy(cur).level, false);
          if (v === null) continue;
          const tSteps = keySteps(t._key, to._key);
          // Reward walking the key toward the destination; the last hop must land within one step.
          let keyProgress = curSteps !== null && tSteps !== null ? clamp((curSteps - tSteps) / 2, -0.5, 0.5) + 0.5 : 0.5;
          if (i === k && tSteps !== null && tSteps > 1) keyProgress -= 0.6;
          const bpmFit = 1 - Math.min(1, tempoDistance(wantBpm, t.bpm) / 6);
          const eFit = 1 - Math.min(1, Math.abs(brain.energy(t).level - wantE) / 3);
          const s = v * 0.5 + keyProgress * 0.25 + bpmFit * 0.15 + eFit * 0.1;
          if (top.length < 8 || s > top[top.length - 1]!.s) {
            top.push({ t, s });
            top.sort((a, b) => b.s - a.s);
            if (top.length > 8) top.pop();
          }
        }
        for (const c of top) {
          const used = new Set(st.used);
          used.add(c.t.id);
          children.push({ seq: [...st.seq, c.t], used, total: st.total + c.s });
        }
      }
      children.sort((a, b) => b.total - a.total);
      const ends = new Map<string, number>();
      beam = [];
      for (const c of children) {
        const end = c.seq[c.seq.length - 1]!.id;
        const n = ends.get(end) ?? 0;
        if (n >= 2) continue;
        ends.set(end, n + 1);
        beam.push(c);
        if (beam.length >= width) break;
      }
    }
    // Close each candidate route into the destination.
    const closed = beam
      .map((st) => ({ st, last: transitionValue(brain, st.seq[st.seq.length - 1]!, to, max, eTo - brain.energy(st.seq[st.seq.length - 1]!).level, false) }))
      .filter((x): x is { st: PathState; last: number } => x.last !== null && x.st.seq.length === k + 1)
      .sort((a, b) => b.st.total + b.last - (a.st.total + a.last));
    for (const { st } of closed.slice(0, limit)) {
      const tracks = [...st.seq, to];
      const transitions = tracks.slice(1).map((t, i) => scoreTransition(brain, tracks[i]!, t, { maxTempoShiftPct: max })!);
      const smoothness = Math.round((transitions.reduce((a, x) => a + x.score, 0) / transitions.length) * 100);
      results.push({ tracks, transitions, smoothness, warnings: [] });
    }
  }

  // Dedupe and rank: smoother first, and fewer hops wins a near tie.
  const seen = new Set<string>();
  const ranked = results
    .filter((r) => {
      const k = r.tracks.map((t) => t.id).join('>');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => b.smoothness - a.smoothness - (b.tracks.length - a.tracks.length) * 2);

  if (!ranked.length && opts.steps === undefined) {
    // Nothing clean: allow one key clash or bigger pitch on a short route so the DJ still gets an answer.
    const wide = findPathRelaxed(brain, from, to, pool, max * 1.6);
    if (wide) return [wide];
  }
  return ranked.slice(0, limit);
}

function findPathRelaxed(brain: DjBrain, from: Track, to: Track, pool: Track[], max: number): TrackPath | null {
  let best: { t: Track; s: number } | null = null;
  for (const t of pool) {
    const a = transitionValue(brain, from, t, max, 0, true);
    const b = a === null ? null : transitionValue(brain, t, to, max, 0, true);
    if (a === null || b === null) continue;
    if (!best || a + b > best.s) best = { t, s: a + b };
  }
  const tracks = best ? [from, best.t, to] : [from, to];
  const transitions = tracks.slice(1).map((t, i) => scoreTransition(brain, tracks[i]!, t, { maxTempoShiftPct: 16, allowClash: true }));
  if (transitions.some((x) => !x)) return null;
  const ts = transitions as TransitionScore[];
  return {
    tracks,
    transitions: ts,
    smoothness: Math.round((ts.reduce((a, x) => a + x.score, 0) / ts.length) * 100),
    warnings: ['No fully harmonic route exists in this pool, so this one has a key clash or a big pitch change. Keep that mix short (echo out or a quick cut on the 1).'],
  };
}

// ------------------------------------------------------------------ teach me

const MOVE_LESSONS: Record<string, (a: string, b: string) => string> = {
  same: (a) => `Both tracks are in ${a}, so every note of one fits the other. You can blend them as long as you like.`,
  adjacent: (a, b) =>
    `${a} → ${b} is one step around the Camelot wheel (a perfect fifth apart). The two keys share 6 of their 7 notes, so melodies sit together and you can do a long blend.`,
  relative: (a, b) =>
    `${a} → ${b} swaps between a minor key and its relative major. They use exactly the same notes; only the mood changes (minor feels darker, major brighter).`,
  'energy-boost': (a, b) =>
    `${a} → ${b} jumps two steps (or seven) around the wheel. That's a deliberate key change that lifts the room. Blend the drums, then let the new key land on a big moment.`,
  diagonal: (a, b) =>
    `${a} → ${b} moves one step and swaps minor/major at the same time. It works, but the shared notes are fewer, so keep the melodic parts apart and swap on a phrase.`,
  clash: (a, b) =>
    `${a} → ${b} are far apart on the Camelot wheel, so their notes will rub against each other. Avoid layering melodies: mix on drums only, use an echo-out, or cut on the 1.`,
};

export interface MixLesson {
  topic: 'key' | 'tempo' | 'energy' | 'phrasing' | 'style' | 'history';
  text: string;
}

/**
 * Explains, in plain words, why `b` does (or doesn't) mix well after `a`:
 * key relationship, tempo change, energy, phrasing and style.
 */
export function explainMix(brain: DjBrain, a: Track, b: Track): MixLesson[] {
  const lessons: MixLesson[] = [];
  const move = harmonicMove(a._key, b._key);
  const ka = a.camelot ?? a.key ?? '?';
  const kb = b.camelot ?? b.key ?? '?';
  if (move) {
    lessons.push({ topic: 'key', text: MOVE_LESSONS[move]!(ka, kb) });
  } else {
    lessons.push({ topic: 'key', text: `One of the tracks has no key detected, so I can't tell whether they clash. Analyse both in Rekordbox, or trust your ears and keep the blend short.` });
  }

  const shift = tempoDistance(a.bpm, b.bpm);
  const mb = matchedBpm(a.bpm, b.bpm);
  const pitch = b.bpm ? round1((a.bpm / mb - 1) * 100) : 0;
  if (Math.abs(mb - b.bpm) > 0.01) {
    lessons.push({ topic: 'tempo', text: `${b.bpm} BPM is ${mb > b.bpm ? 'half' : 'double'} the tempo of ${a.bpm} BPM, so the beats still line up (every other beat). Half/double-time mixes feel like a gear change: drop it on the 1 after a breakdown rather than a long blend.` });
  } else if (shift < 0.5) {
    lessons.push({ topic: 'tempo', text: `Same tempo (${a.bpm} vs ${b.bpm} BPM): no pitch change needed.` });
  } else {
    const keyLock = Math.abs(pitch) > 3 ? ' That is enough to shift the key by about a semitone, so turn on Master Tempo (key lock) or the key relationship above stops being true.' : ' Under about 3% most people won\'t hear the pitch change, even without key lock.';
    lessons.push({ topic: 'tempo', text: `${a.bpm} → ${b.bpm} BPM means pitching the incoming track ${pitch > 0 ? '+' : ''}${pitch}%.${keyLock}` });
  }

  const ea = brain.energy(a);
  const eb = brain.energy(b);
  const d = round1(eb.level - ea.level);
  const src = eb.source === 'estimate' || ea.source === 'estimate' ? ' (estimated from genre and BPM; tag tracks "Energy 1–10" for better advice)' : '';
  if (Math.abs(d) < 0.5) lessons.push({ topic: 'energy', text: `Energy stays level (${ea.level} → ${eb.level})${src}. Good for holding a groove; to build, pick something a notch higher next.` });
  else if (d > 0) lessons.push({ topic: 'energy', text: `Energy goes up ${d} (${ea.level} → ${eb.level})${src}. Lifts of 1–2 feel natural; bigger jumps land best after a breakdown.` });
  else lessons.push({ topic: 'energy', text: `Energy drops ${Math.abs(d)} (${ea.level} → ${eb.level})${src}. Drops work as a reset; do it during the outgoing track's breakdown so the floor doesn't stall.` });

  lessons.push({ topic: 'phrasing', text: 'Dance music is built in 8-bar phrases (32 beats), grouped into 16 and 32. Start the incoming track so its first phrase lines up with the start of a phrase in the outgoing one, and swap the bass on a phrase boundary. Rekordbox\'s phrase analysis (Intro, Up, Chorus, Outro) shows you where those are.' });

  if (a.genre && b.genre && a.genre !== b.genre) lessons.push({ topic: 'style', text: `Genre changes from ${a.genre} to ${b.genre}. Bridges between styles work best when the drums are similar; lean on the percussion and bring the new style's signature sound in later.` });
  else if (a.artist && a.artist === b.artist) lessons.push({ topic: 'style', text: 'Same artist back to back: smooth, but the crowd may feel it repeating. Usually better with one track in between.' });

  const played = brain.pairCount(a.id, b.id);
  if (played) lessons.push({ topic: 'history', text: `You've played this exact mix ${played}× before, so you already know it works.` });
  return lessons;
}

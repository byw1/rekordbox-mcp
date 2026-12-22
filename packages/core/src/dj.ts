/**
 * DJ intelligence on top of the library: energy, transition scoring,
 * energy-curve set planning, phrase-aware transition plans, play-history
 * insights, duplicate detection, cleanup suggestions and smart crates.
 *
 * Everything here is pure and synchronous except where it reads analysis
 * files, so it stays fast on 50k-track libraries.
 */
import type { Beat, Phrase } from './anlz.js';
import { harmonicMove, harmonicScore, tempoDistance, type HarmonicMove } from './keys.js';
import type { Cue, HistorySession, RekordboxLibrary, Track } from './library.js';

// ------------------------------------------------------------------ helpers

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round1 = (v: number): number => Math.round(v * 10) / 10;

function norm(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** BPM of `b` moved to the half/double-time octave closest to `a`. */
export function matchedBpm(a: number, b: number): number {
  const c = [b, b * 2, b / 2];
  return c.reduce((best, x) => (Math.abs(x - a) < Math.abs(best - a) ? x : best), b);
}

/** Folds half/double-time BPMs toward a genre's typical tempo, but only when that is plausible. */
function foldToward(typical: number, bpm: number): number {
  const m = matchedBpm(typical, bpm);
  return Math.abs(m - typical) / typical <= 0.15 ? m : bpm;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

// ------------------------------------------------------------------ genres

interface GenreClass {
  name: string;
  re: RegExp;
  energy: number;
  bpm: number;
}

// Order matters: first match wins.
const GENRE_CLASSES: GenreClass[] = [
  { name: 'Drum & Bass', re: /drum.?(and|&|n).?bass|\bdnb\b|\bd.?n.?b\b|jungle|liquid/, energy: 8, bpm: 174 },
  { name: 'Hard Techno', re: /hard ?techno|hardstyle|hardcore|gabber|schranz|industrial/, energy: 9, bpm: 150 },
  { name: 'Dubstep / Bass', re: /dubstep|riddim|\bbass music\b|trap|future bass/, energy: 8, bpm: 140 },
  { name: 'Trance', re: /trance|psy/, energy: 7.5, bpm: 138 },
  { name: 'Melodic Techno', re: /melodic (house|techno)|progressive/, energy: 6, bpm: 124 },
  { name: 'Techno', re: /techno|peak time|raw/, energy: 7, bpm: 132 },
  { name: 'Tech House', re: /tech ?house|minimal/, energy: 6.5, bpm: 126 },
  { name: 'Garage / Breaks', re: /garage|\bukg\b|2.?step|breaks|breakbeat|electro\b|bassline|speed garage/, energy: 6.5, bpm: 132 },
  { name: 'Afro House', re: /afro|amapiano|organic|tribal/, energy: 5, bpm: 122 },
  { name: 'Deep House', re: /deep|lo.?fi house|soulful/, energy: 4.5, bpm: 120 },
  { name: 'Disco / Funk', re: /disco|funk|boogie|nu.?disco|indie dance/, energy: 5.5, bpm: 120 },
  { name: 'House', re: /house|club|dance|edm|electronic/, energy: 6, bpm: 124 },
  { name: 'Downtempo', re: /ambient|chill|downtempo|lounge|balearic|trip.?hop|jazz|lo.?fi|instrumental|classical/, energy: 2.5, bpm: 95 },
  { name: 'Hip-Hop / R&B', re: /hip.?hop|rap|r.?n.?b|r&b|soul|reggaeton|dancehall|afrobeats?/, energy: 5, bpm: 95 },
  { name: 'Pop', re: /pop|rock|indie|latin|reggae/, energy: 5, bpm: 115 },
];

export function genreClass(genre: string): GenreClass | null {
  const g = norm(genre).replace(/ and /g, ' & ');
  if (!g) return null;
  const raw = genre.toLowerCase();
  return GENRE_CLASSES.find((c) => c.re.test(g) || c.re.test(raw)) ?? null;
}

// ------------------------------------------------------------------ energy

export type EnergySource = 'tag' | 'comment' | 'estimate';

export interface Energy {
  /** 1–10 */
  level: number;
  source: EnergySource;
}

const TAG_ENERGY: Array<[RegExp, number]> = [
  [/\benergy\s*[:=-]?\s*(10|[1-9])\b/i, -1],
  [/peak|banger|weapon|high energy|hands up|anthem|rave/i, 8.5],
  [/closing|closer|last track|encore/i, 6],
  [/warm.?up|opener|opening|early|chill|deep|lounge|dinner|ambient/i, 3.5],
  [/groove|driving|mid/i, 6],
];

/**
 * Energy 1–10 for a track. Uses an explicit rating when the DJ has one
 * (a My Tag or a Mixed In Key "Energy 7" comment), otherwise estimates it
 * from genre and tempo.
 */
export function estimateEnergy(t: Pick<Track, 'genre' | 'bpm' | 'comment' | 'myTags'>): Energy {
  for (const tag of t.myTags) {
    for (const [re, v] of TAG_ENERGY) {
      const m = re.exec(tag);
      if (m) return { level: v < 0 ? Number(m[1]) : v, source: 'tag' };
    }
  }
  const m = /\benergy\s*[:=-]?\s*(10|[1-9])\b/i.exec(t.comment);
  if (m) return { level: Number(m[1]), source: 'comment' };

  const gc = genreClass(t.genre);
  const bpm = t.bpm || 0;
  if (gc) {
    if (!bpm) return { level: gc.energy, source: 'estimate' };
    const b = foldToward(gc.bpm, bpm);
    return { level: round1(clamp(gc.energy + clamp((b - gc.bpm) / 6, -1.5, 1.5), 1, 10)), source: 'estimate' };
  }
  if (!bpm) return { level: 5, source: 'estimate' };
  return { level: round1(clamp(1 + (bpm - 80) / 10, 1, 9.5)), source: 'estimate' };
}

// ------------------------------------------------------------------ the brain (per library snapshot)

export interface GigTrackSession {
  session: HistorySession;
  tracks: Track[];
}

/**
 * Derived knowledge about a loaded library: energy per track, which
 * transitions the DJ has actually played before, and when each track was
 * last played. Built once per library snapshot and cached.
 */
export class DjBrain {
  private static cache = new WeakMap<readonly Track[], DjBrain>();

  readonly sessions: GigTrackSession[];
  private energies = new Map<string, Energy>();
  private pairs = new Map<string, Map<string, number>>();
  private last = new Map<string, string>();
  private sessionCounts = new Map<string, number>();
  readonly tracks: readonly Track[];
  readonly byId: Map<string, Track>;

  static for(lib: RekordboxLibrary): DjBrain {
    const all = lib.allTracks();
    let b = DjBrain.cache.get(all);
    if (!b) {
      b = new DjBrain(all, lib.histories().map((session) => ({ session, tracks: lib.historyTracks(session.id) })));
      DjBrain.cache.set(all, b);
    }
    return b;
  }

  constructor(tracks: readonly Track[], sessions: GigTrackSession[]) {
    this.tracks = tracks;
    this.byId = new Map(tracks.map((t) => [t.id, t]));
    this.sessions = sessions.filter((s) => s.tracks.length > 0).sort((a, b) => (b.session.date ?? '').localeCompare(a.session.date ?? ''));
    for (const { session, tracks: list } of this.sessions) {
      const seen = new Set<string>();
      for (let i = 0; i < list.length; i++) {
        const t = list[i]!;
        if (!seen.has(t.id)) {
          seen.add(t.id);
          this.sessionCounts.set(t.id, (this.sessionCounts.get(t.id) ?? 0) + 1);
        }
        if (session.date && (this.last.get(t.id) ?? '') < session.date) this.last.set(t.id, session.date);
        if (i > 0) {
          const from = list[i - 1]!.id;
          const m = this.pairs.get(from) ?? this.pairs.set(from, new Map()).get(from)!;
          m.set(t.id, (m.get(t.id) ?? 0) + 1);
        }
      }
    }
  }

  energy(t: Track): Energy {
    let e = this.energies.get(t.id);
    if (!e) {
      e = estimateEnergy(t);
      this.energies.set(t.id, e);
    }
    return e;
  }

  /** Times the DJ played `a` straight into `b`. */
  pairCount(a: string, b: string): number {
    return this.pairs.get(a)?.get(b) ?? 0;
  }

  allPairs(): Array<{ from: string; to: string; times: number }> {
    return [...this.pairs.entries()].flatMap(([from, m]) => [...m.entries()].map(([to, times]) => ({ from, to, times })));
  }

  lastPlayed(id: string): string | null {
    return this.last.get(id) ?? null;
  }

  sessionsPlayed(id: string): number {
    return this.sessionCounts.get(id) ?? 0;
  }

  /** Ids of tracks played in the most recent `n` sessions. */
  recentlyPlayed(n: number): Set<string> {
    return new Set(this.sessions.slice(0, n).flatMap((s) => s.tracks.map((t) => t.id)));
  }

  findSession(ref: string): GigTrackSession | undefined {
    if (ref === 'last') return this.sessions[0];
    return this.sessions.find((s) => s.session.id === ref || s.session.date === ref || s.session.name === ref);
  }
}

// ------------------------------------------------------------------ transition scoring

export interface TransitionScore {
  /** 0–1 */
  score: number;
  keyMove: HarmonicMove | null;
  tempoShiftPct: number;
  energyDelta: number;
  /** The DJ has played this exact transition before */
  playedBefore: number;
  reasons: string[];
}

export interface ScoreOptions {
  maxTempoShiftPct?: number;
  /** Desired energy change (b − a); default 0 */
  wantEnergyDelta?: number;
  allowClash?: boolean;
}

/** Fast numeric part of scoreTransition (no allocations); null when unmixable. */
export function transitionValue(brain: DjBrain, a: Track, b: Track, max: number, want: number, allowClash: boolean): number | null {
  const shift = tempoDistance(a.bpm, b.bpm);
  if (!(shift <= max)) return null;
  const h = harmonicScore(a._key, b._key);
  if (h === 0 && !allowClash) return null;
  const delta = brain.energy(b).level - brain.energy(a).level;
  const energyFit = 1 - Math.min(1, Math.abs(delta - want) / 3);
  const sameGenre = !!a.genre && a.genre === b.genre;
  let score = 0.4 * h + 0.25 * (1 - shift / Math.max(max, 0.1)) + 0.15 * energyFit + 0.05 * (b.rating / 5) + (sameGenre ? 0.05 : 0) + (brain.pairCount(a.id, b.id) ? 0.1 : 0);
  if (a.artist && a.artist === b.artist) score -= 0.08;
  return clamp(score, 0, 1);
}

/** How well `b` follows `a`. Returns null when it cannot be mixed (tempo too far, keys clash). */
export function scoreTransition(brain: DjBrain, a: Track, b: Track, opts: ScoreOptions = {}): TransitionScore | null {
  const max = opts.maxTempoShiftPct ?? 6;
  const v = transitionValue(brain, a, b, max, opts.wantEnergyDelta ?? 0, !!opts.allowClash);
  if (v === null) return null;
  const shift = tempoDistance(a.bpm, b.bpm);
  const move = harmonicMove(a._key, b._key);
  const delta = round1(brain.energy(b).level - brain.energy(a).level);
  const played = brain.pairCount(a.id, b.id);
  const reasons: string[] = [];
  reasons.push(move ? `${move} key (${a.camelot ?? '?'}→${b.camelot ?? '?'})` : 'key unknown');
  reasons.push(`${round1(shift)}% pitch`);
  if (Math.abs(delta) >= 0.5) reasons.push(`energy ${delta > 0 ? '+' : ''}${delta}`);
  if (played) reasons.push(`you've played this mix ${played}×`);
  return { score: Math.round(v * 1000) / 1000, keyMove: move, tempoShiftPct: round1(shift), energyDelta: delta, playedBefore: played, reasons };
}

// ------------------------------------------------------------------ energy curves

export type SetShape = 'warmup' | 'peak' | 'journey' | 'closing' | 'rollercoaster' | 'steady';

export const SHAPES: Record<SetShape, string> = {
  warmup: 'Opening slot: starts low (3) and builds gently to 6',
  peak: 'Peak time: starts at 6.5, climbs to 9 around 80% and holds',
  journey: 'Full night arc: 3.5 → peak 8.5 at 75% → lands at 6.5',
  closing: 'Closing: from 8 winding down to 4.5',
  rollercoaster: 'Waves of tension and release, trending upward',
  steady: 'Holds one energy level throughout',
};

function interp(points: number[], p: number): number {
  if (points.length === 1) return points[0]!;
  const x = clamp(p, 0, 1) * (points.length - 1);
  const i = Math.min(points.length - 2, Math.floor(x));
  return points[i]! + (points[i + 1]! - points[i]!) * (x - i);
}

/** Target energy (1–10) at progress p ∈ [0,1]. */
export function targetEnergy(shape: SetShape, p: number, start?: number, end?: number): number {
  switch (shape) {
    case 'warmup': return interp([start ?? 3, (start ?? 3) * 0.6 + (end ?? 6) * 0.4, end ?? 6], p);
    case 'peak': return interp([start ?? 6.5, 7.5, 8.3, 9, end ?? 8.8], p);
    case 'journey': {
      const s = start ?? 3.5;
      const e = end ?? 6.5;
      const top = clamp(Math.max(s, e) + 2, 7, 9.5);
      return interp([s, (s + top) / 2, top - 0.5, top, e], p);
    }
    case 'closing': return interp([start ?? 8, 7, 6, end ?? 4.5], p);
    case 'rollercoaster': {
      const s = start ?? 5;
      const e = end ?? 7.5;
      return clamp(s + (e - s) * p + 1.4 * Math.sin(p * Math.PI * 4), 1, 10);
    }
    case 'steady': return start ?? end ?? 6;
  }
}

// ------------------------------------------------------------------ set planning

export interface SetPlanOptions {
  pool: readonly Track[];
  seed?: Track;
  /** Number of tracks (ignored when durationMin is set) */
  length?: number;
  /** Target play time in minutes (assumes ~70% of each track is heard) */
  durationMin?: number;
  shape?: SetShape;
  energyStart?: number;
  energyEnd?: number;
  /** Explicit energy targets, evenly spaced over the set (overrides shape) */
  energyCurve?: number[];
  /** Explicit BPM targets, evenly spaced over the set */
  bpmCurve?: number[];
  bpmStart?: number;
  bpmEnd?: number;
  maxTempoShiftPct?: number;
  excludeIds?: Set<string>;
  /** Wider search = better sets, slower. Default 8. */
  beamWidth?: number;
  /** 0–1: favour crowd-pleasers (tracks the DJ plays often and rates highly). Default 0. */
  familiarity?: number;
}

export interface PlannedStep {
  track: Track;
  energy: number;
  energySource: EnergySource;
  targetEnergy: number;
  transition: TransitionScore | null;
}

export interface SetPlan {
  steps: PlannedStep[];
  /** 0–100: how well the set follows the energy curve and how smooth the mixes are */
  fit: number;
  playMinutes: number;
  warnings: string[];
}

export const PLAYED_FRACTION = 0.7;

interface BeamState {
  seq: Track[];
  used: Set<string>;
  trans: Array<TransitionScore | null>;
  total: number;
}

export function planSet(brain: DjBrain, opts: SetPlanOptions): SetPlan {
  const warnings: string[] = [];
  const maxShift = opts.maxTempoShiftPct ?? 6;
  const exclude = opts.excludeIds ?? new Set<string>();
  const pool = opts.pool.filter((t) => !t.isSample && t.bpm > 0 && !exclude.has(t.id));
  if (opts.seed && !pool.some((t) => t.id === opts.seed!.id)) pool.push(opts.seed);
  if (!pool.length) return { steps: [], fit: 0, playMinutes: 0, warnings: ['No usable tracks (they need a BPM).'] };

  let n: number;
  if (opts.durationMin) {
    const durs = pool.map((t) => t.durationSec).filter((d) => d > 0).sort((a, b) => a - b);
    const median = durs[Math.floor(durs.length / 2)] ?? 300;
    n = Math.ceil((opts.durationMin * 60) / (median * PLAYED_FRACTION));
  } else n = opts.length ?? 12;
  n = clamp(Math.round(n), 2, 80);
  if (n > pool.length) {
    warnings.push(`Only ${pool.length} usable tracks in the pool.`);
    n = pool.length;
  }

  const shape = opts.shape ?? 'journey';
  const energyAt = (i: number): number => {
    const p = n > 1 ? i / (n - 1) : 0;
    return opts.energyCurve?.length ? interp(opts.energyCurve, p) : targetEnergy(shape, p, opts.energyStart, opts.energyEnd);
  };
  const bpmAt = (i: number): number | null => {
    const p = n > 1 ? i / (n - 1) : 0;
    if (opts.bpmCurve?.length) return interp(opts.bpmCurve, p);
    if (opts.bpmStart || opts.bpmEnd) {
      const s = opts.bpmStart ?? opts.bpmEnd!;
      const e = opts.bpmEnd ?? opts.bpmStart!;
      return s + (e - s) * p;
    }
    return null;
  };
  const eTargets = Array.from({ length: n }, (_, i) => energyAt(i));
  const bTargets = Array.from({ length: n }, (_, i) => bpmAt(i));
  const energyMatch = (t: Track, i: number): number => 1 - Math.min(1, Math.abs(brain.energy(t).level - eTargets[i]!) / 3);
  const bpmMatch = (t: Track, i: number): number => {
    const b = bTargets[i];
    return b == null ? 1 : 1 - Math.min(1, tempoDistance(b, t.bpm) / 8);
  };

  const fam = clamp(opts.familiarity ?? 0, 0, 1);
  const popularity = (t: Track): number => clamp((brain.sessionsPlayed(t.id) * 2 + t.playCount / 5 + t.rating) / 10, 0, 1);

  // Starting points
  let beam: BeamState[];
  if (opts.seed) {
    beam = [{ seq: [opts.seed], used: new Set([opts.seed.id]), trans: [null], total: energyMatch(opts.seed, 0) }];
  } else {
    beam = pool
      .map((t) => ({ t, s: energyMatch(t, 0) * 0.6 + bpmMatch(t, 0) * 0.3 + (t.rating / 5) * 0.1 + fam * 0.2 * popularity(t) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, opts.beamWidth ?? 8)
      .map(({ t, s }) => ({ seq: [t], used: new Set([t.id]), trans: [null], total: s }));
  }

  // Pool sorted by BPM so each step only scans the tempo windows that can mix.
  const byBpm = [...pool].sort((a, b) => a.bpm - b.bpm);
  const lowerBound = (v: number): number => {
    let lo = 0;
    let hi = byBpm.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byBpm[mid]!.bpm < v) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const candidates = function* (bpm: number, pct: number): Generator<Track> {
    const f = Math.min(pct / 100, 0.33); // windows can't overlap below 33%
    for (const m of [0.5, 1, 2]) {
      const lo = (bpm * (1 - f)) * m;
      const hi = (bpm * (1 + f)) * m;
      for (let i = lowerBound(lo - 1e-9); i < byBpm.length && byBpm[i]!.bpm <= hi + 1e-9; i++) {
        yield byBpm[i]!;
      }
    }
  };

  const width = opts.beamWidth ?? 8;
  const branch = 6;
  let relaxed = false;
  for (let i = 1; i < n; i++) {
    const wantE = eTargets[i]!;
    const children: BeamState[] = [];
    for (const st of beam) {
      const cur = st.seq[st.seq.length - 1]!;
      const recentArtists = new Set(st.seq.slice(-3).map((t) => t.artist).filter(Boolean));
      const top: Array<{ t: Track; s: number }> = [];
      const sOpts: ScoreOptions = { maxTempoShiftPct: relaxed ? maxShift * 1.5 : maxShift, wantEnergyDelta: wantE - brain.energy(cur).level, allowClash: relaxed };
      for (const t of candidates(cur.bpm, sOpts.maxTempoShiftPct!)) {
        if (st.used.has(t.id)) continue;
        const v = transitionValue(brain, cur, t, sOpts.maxTempoShiftPct!, sOpts.wantEnergyDelta!, relaxed);
        if (v === null) continue;
        let s = v * 0.55 + energyMatch(t, i) * 0.35 + bpmMatch(t, i) * 0.1;
        if (t.artist && recentArtists.has(t.artist)) s -= 0.15;
        if (fam) s += fam * 0.15 * popularity(t);
        if (top.length < branch || s > top[top.length - 1]!.s) {
          top.push({ t, s });
          top.sort((a, b) => b.s - a.s);
          if (top.length > branch) top.pop();
        }
      }
      for (const c of top) {
        const used = new Set(st.used);
        used.add(c.t.id);
        children.push({ seq: [...st.seq, c.t], used, trans: [...st.trans, scoreTransition(brain, cur, c.t, sOpts)], total: st.total + c.s });
      }
    }
    if (!children.length) {
      if (!relaxed) {
        relaxed = true;
        warnings.push('Ran out of clean harmonic mixes; allowed some key clashes and bigger pitch changes.');
        i--;
        continue;
      }
      warnings.push(`Stopped at ${beam[0]!.seq.length} tracks: nothing left that mixes in.`);
      break;
    }
    children.sort((a, b) => b.total - a.total);
    // keep diversity: at most 2 states ending on the same track
    const endCount = new Map<string, number>();
    beam = [];
    for (const c of children) {
      const last = c.seq[c.seq.length - 1]!.id;
      const k = endCount.get(last) ?? 0;
      if (k >= 2) continue;
      endCount.set(last, k + 1);
      beam.push(c);
      if (beam.length >= width) break;
    }
  }

  const best = beam[0]!;
  let seq = best.seq;
  let trans = best.trans;
  if (opts.durationMin) {
    let acc = 0;
    let cut = seq.length;
    for (let i = 0; i < seq.length; i++) {
      acc += seq[i]!.durationSec * PLAYED_FRACTION;
      if (acc >= opts.durationMin * 60) { cut = i + 1; break; }
    }
    seq = seq.slice(0, cut);
    trans = trans.slice(0, cut);
  }
  return finishPlan(brain, seq, trans, (i, len) => (opts.energyCurve?.length ? interp(opts.energyCurve, len > 1 ? i / (len - 1) : 0) : targetEnergy(shape, len > 1 ? i / (len - 1) : 0, opts.energyStart, opts.energyEnd)), warnings);
}

/** Scores an ordered list of tracks as a set (used for hand-curated or re-ordered sets). */
export function describeSet(brain: DjBrain, tracks: Track[], opts: { shape?: SetShape; maxTempoShiftPct?: number } = {}): SetPlan {
  const trans = tracks.map((t, i) => (i === 0 ? null : scoreTransition(brain, tracks[i - 1]!, t, { maxTempoShiftPct: Math.max(16, opts.maxTempoShiftPct ?? 0), allowClash: true })));
  const target = opts.shape ? (i: number, len: number) => targetEnergy(opts.shape!, len > 1 ? i / (len - 1) : 0) : (i: number) => brain.energy(tracks[i]!).level;
  return finishPlan(brain, tracks, trans, target, []);
}

function finishPlan(brain: DjBrain, seq: Track[], trans: Array<TransitionScore | null>, target: (i: number, len: number) => number, warnings: string[]): SetPlan {
  const steps: PlannedStep[] = seq.map((t, i) => {
    const e = brain.energy(t);
    return { track: t, energy: e.level, energySource: e.source, targetEnergy: round1(target(i, seq.length)), transition: trans[i] ?? null };
  });
  const em = steps.reduce((a, s) => a + (1 - Math.min(1, Math.abs(s.energy - s.targetEnergy) / 3)), 0) / Math.max(1, steps.length);
  const ts = steps.slice(1).map((s) => s.transition?.score ?? 0);
  const tm = ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : 1;
  const clashes = steps.filter((s) => s.transition?.keyMove === 'clash').length;
  if (clashes) warnings.push(`${clashes} transition${clashes > 1 ? 's' : ''} with clashing keys: keep those mixes short.`);
  const estimated = steps.filter((s) => s.energySource === 'estimate').length;
  if (estimated === steps.length && steps.length) warnings.push('Energy is estimated from genre and BPM. Tag tracks with "Energy 1–10" (My Tag or comment, e.g. from Mixed In Key) for sharper curves.');
  return {
    steps,
    fit: Math.round((em * 0.5 + tm * 0.5) * 100),
    playMinutes: Math.round(seq.reduce((a, t) => a + t.durationSec * PLAYED_FRACTION, 0) / 60),
    warnings,
  };
}

// ------------------------------------------------------------------ phrase-aware transitions

export interface TrackInsight {
  phrases?: Phrase[] | null;
  beats?: Beat[] | null;
  cues?: Cue[] | null;
}

export interface TransitionPlan {
  fromId: string;
  toId: string;
  keyMove: HarmonicMove | null;
  /** Pitch to apply to the incoming track, in %, to match the outgoing BPM */
  pitchPct: number;
  /** Incoming plays at half/double time relative to the outgoing one */
  halfDouble: boolean;
  energyDelta: number;
  /** When to start bringing in the next track (outgoing track time) */
  mixOutAtMs: number;
  mixOutFrom: string;
  /** Where to cue the incoming track */
  mixInAtMs: number;
  mixInFrom: string;
  blendBars: number;
  technique: string;
  tips: string[];
  difficulty: 'easy' | 'medium' | 'hard';
}

function barMs(bpm: number): number {
  return bpm > 0 ? 240_000 / bpm : 2000;
}

function pow2Bars(bars: number): number {
  for (const b of [64, 32, 16, 8]) if (bars >= b) return b;
  return 4;
}

const fmt = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Plans the mix from `a` into `b` using phrases, beat grids and cues when
 * the analysis is available, and sensible defaults when not.
 */
export function planTransition(brain: DjBrain, a: Track, b: Track, ia: TrackInsight = {}, ib: TrackInsight = {}): TransitionPlan {
  const move = harmonicMove(a._key, b._key);
  const mb = matchedBpm(a.bpm, b.bpm);
  const halfDouble = Math.abs(mb - b.bpm) > 0.01;
  const pitchPct = b.bpm ? round1((a.bpm / mb - 1) * 100) : 0;
  const ea = brain.energy(a).level;
  const eb = brain.energy(b).level;
  const delta = round1(eb - ea);
  const aBar = barMs(a.bpm);
  const aLen = a.durationSec * 1000;

  // Outgoing: where to start the mix
  let outAt = Math.max(0, aLen - 32 * aBar);
  let outFrom = '32 bars before the end (no phrase data)';
  const aPh = (ia.phrases ?? []).filter((p) => p.startMs !== null);
  const outro = [...aPh].reverse().find((p) => /outro/i.test(p.label));
  if (outro) {
    outAt = outro.startMs!;
    outFrom = `start of the outro phrase (${Math.round((outro.endBeat - outro.startBeat) / 4)} bars)`;
  } else {
    const lateMemory = (ia.cues ?? []).filter((c) => c.kind === 'memory' && c.timeMs > aLen * 0.6);
    if (lateMemory.length) {
      outAt = lateMemory[lateMemory.length - 1]!.timeMs;
      outFrom = 'your last memory cue';
    } else if (aPh.length > 1) {
      const lastPh = aPh[aPh.length - 1]!;
      outAt = lastPh.startMs!;
      outFrom = `start of the last phrase (${lastPh.label})`;
    }
  }
  const outroBars = Math.max(4, (aLen - outAt) / aBar);

  // Incoming: where to cue
  let inAt = ib.beats?.[0]?.timeMs ?? 0;
  let inFrom = ib.beats?.length ? 'first beat' : 'start of the track';
  const hotA = (ib.cues ?? []).find((c) => c.kind === 'hot' && c.slot === 'A');
  const firstMem = (ib.cues ?? []).find((c) => c.kind === 'memory');
  if (firstMem && firstMem.timeMs < b.durationSec * 1000 * 0.3) {
    inAt = firstMem.timeMs;
    inFrom = 'your first memory cue';
  } else if (hotA && hotA.timeMs < b.durationSec * 1000 * 0.3) {
    inAt = hotA.timeMs;
    inFrom = 'hot cue A';
  }
  const bPh = (ib.phrases ?? []).filter((p) => p.startMs !== null);
  const intro = bPh.find((p) => /intro/i.test(p.label));
  const introBars = intro ? Math.max(4, (intro.endBeat - intro.startBeat) / 4) : 32;
  const firstBig = bPh.find((p) => /chorus|up/i.test(p.label));

  const shift = tempoDistance(a.bpm, b.bpm);
  const tips: string[] = [];
  let blend = pow2Bars(Math.min(outroBars, introBars));
  let technique: string;
  if (halfDouble) {
    technique = 'Tempo switch: let the outgoing track break down, then drop the incoming one on the 1 at its new tempo.';
    blend = Math.min(blend, 8);
  } else if (move === 'clash' || (move === null && (a.camelot || b.camelot))) {
    technique = 'Keys clash: keep it short. Echo or filter out the outgoing track and bring the next one in on a phrase start.';
    blend = Math.min(blend, 8);
  } else if (move === 'energy-boost') {
    technique = 'Energy-boost key move: blend the intros, then let the new key land on its first big phrase for a lift.';
  } else if (move === 'diagonal') {
    technique = 'Diagonal key move: medium blend, swap the bass on a phrase boundary and keep the mids low until then.';
    blend = Math.min(blend, 16);
  } else {
    technique = 'Harmonic blend: long EQ mix, swap the bass at a phrase boundary.';
  }
  if (delta >= 2) tips.push(`Big energy jump (+${delta}): use a breakdown or filter sweep so it doesn't feel abrupt.`);
  if (delta <= -2) tips.push(`Energy drops (${delta}): mix during the outgoing track's breakdown so the floor doesn't notice.`);
  if (Math.abs(pitchPct) > 4) tips.push(`Pitch the incoming track ${pitchPct > 0 ? '+' : ''}${pitchPct}%: turn on Master Tempo / key lock.`);
  else if (pitchPct) tips.push(`Pitch the incoming track ${pitchPct > 0 ? '+' : ''}${pitchPct}%.`);
  if (firstBig?.startMs != null) tips.push(`Its first ${firstBig.label.toLowerCase()} lands at ${fmt(firstBig.startMs)}: have the outgoing track gone by then.`);
  if (brain.pairCount(a.id, b.id)) tips.push(`You've played this exact mix ${brain.pairCount(a.id, b.id)}× before.`);

  const difficulty: TransitionPlan['difficulty'] = halfDouble || move === 'clash' || shift > 6 ? 'hard' : move === 'diagonal' || move === 'energy-boost' || shift > 3 || Math.abs(delta) >= 2 ? 'medium' : 'easy';
  return { fromId: a.id, toId: b.id, keyMove: move, pitchPct, halfDouble, energyDelta: delta, mixOutAtMs: Math.round(outAt), mixOutFrom: outFrom, mixInAtMs: Math.round(inAt), mixInFrom: inFrom, blendBars: blend, technique, tips, difficulty };
}

// ------------------------------------------------------------------ play history insights

export type GigArc = 'build' | 'peak' | 'arc' | 'wind-down' | 'waves' | 'flat';

export interface GigSummary {
  id: string;
  name: string;
  date: string | null;
  tracks: number;
  minutes: number;
  bpm: { start: number; end: number; min: number; max: number };
  energy: number[];
  arc: GigArc;
  keyMoves: Record<string, number>;
  /** 0–100: share of harmonic, in-tempo transitions */
  smoothness: number;
  topGenres: string[];
}

function classifyArc(e: number[]): GigArc {
  if (e.length < 3) return 'flat';
  const third = Math.max(1, Math.floor(e.length / 3));
  const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const a = avg(e.slice(0, third));
  const b = avg(e.slice(third, e.length - third));
  const c = avg(e.slice(e.length - third));
  const spread = Math.max(...e) - Math.min(...e);
  if (spread < 1.2) return 'flat';
  if (b > a + 0.7 && b > c + 0.7) return 'arc';
  if (c > a + 1) return a > 6 ? 'peak' : 'build';
  if (a > c + 1) return 'wind-down';
  return 'waves';
}

export function summariseGig(brain: DjBrain, s: GigTrackSession): GigSummary {
  const ts = s.tracks.filter((t) => !t.isSample);
  const energy = ts.map((t) => brain.energy(t).level);
  const bpms = ts.map((t) => t.bpm).filter((b) => b > 0);
  const moves: Record<string, number> = {};
  let smooth = 0;
  for (let i = 1; i < ts.length; i++) {
    const m = harmonicMove(ts[i - 1]!._key, ts[i]!._key) ?? 'unknown';
    moves[m] = (moves[m] ?? 0) + 1;
    if (m !== 'clash' && tempoDistance(ts[i - 1]!.bpm, ts[i]!.bpm) <= 6) smooth++;
  }
  const genres = new Map<string, number>();
  for (const t of ts) if (t.genre) genres.set(t.genre, (genres.get(t.genre) ?? 0) + 1);
  return {
    id: s.session.id,
    name: s.session.name,
    date: s.session.date,
    tracks: ts.length,
    minutes: Math.round(ts.reduce((a, t) => a + t.durationSec * PLAYED_FRACTION, 0) / 60),
    bpm: { start: bpms[0] ?? 0, end: bpms[bpms.length - 1] ?? 0, min: bpms.length ? Math.min(...bpms) : 0, max: bpms.length ? Math.max(...bpms) : 0 },
    energy,
    arc: classifyArc(energy),
    keyMoves: moves,
    smoothness: ts.length > 1 ? Math.round((smooth / (ts.length - 1)) * 100) : 100,
    topGenres: [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => g),
  };
}

export interface GigInsights {
  totalSessions: number;
  sessions: GigSummary[];
  signatureTransitions: Array<{ from: Track; to: Track; times: number }>;
  goTo: Array<{ track: Track; sessions: number; last: string | null }>;
  restingFavourites: Array<{ track: Track; sessions: number; last: string | null }>;
  unplayedGems: Track[];
  habits: string[];
}

/** What the DJ's past gigs say about their style. `today` as YYYY-MM-DD. */
export function gigInsights(brain: DjBrain, opts: { sessions?: number; limit?: number; today?: string } = {}): GigInsights {
  const limit = opts.limit ?? 15;
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const summaries = brain.sessions.slice(0, opts.sessions ?? 10).map((s) => summariseGig(brain, s));
  const signature = brain
    .allPairs()
    .filter((p) => p.times > 1)
    .sort((a, b) => b.times - a.times)
    .slice(0, limit)
    .map((p) => ({ from: brain.byId.get(p.from)!, to: brain.byId.get(p.to)!, times: p.times }))
    .filter((p) => p.from && p.to);
  const played = brain.tracks.filter((t) => brain.sessionsPlayed(t.id) > 0);
  const goTo = played
    .map((track) => ({ track, sessions: brain.sessionsPlayed(track.id), last: brain.lastPlayed(track.id) }))
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, limit);
  const resting = played
    .map((track) => ({ track, sessions: brain.sessionsPlayed(track.id), last: brain.lastPlayed(track.id) }))
    .filter((x) => x.sessions >= 2 && x.last && daysBetween(x.last, today) > 120)
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, limit);
  const gems = brain.tracks
    .filter((t) => !t.isSample && t.rating >= 4 && brain.sessionsPlayed(t.id) === 0)
    .sort((a, b) => b.rating - a.rating || (b.dateAdded ?? '').localeCompare(a.dateAdded ?? ''))
    .slice(0, limit);

  const habits: string[] = [];
  if (summaries.length >= 2) {
    const arcs = new Map<GigArc, number>();
    for (const s of summaries) arcs.set(s.arc, (arcs.get(s.arc) ?? 0) + 1);
    const [topArc, n] = [...arcs.entries()].sort((a, b) => b[1] - a[1])[0]!;
    habits.push(`Your most common set shape is "${topArc}" (${n} of ${summaries.length} recent sessions).`);
    const sm = Math.round(summaries.reduce((a, s) => a + s.smoothness, 0) / summaries.length);
    habits.push(`${sm}% of your recent transitions are harmonic and within 6% pitch.`);
    const len = Math.round(summaries.reduce((a, s) => a + s.tracks, 0) / summaries.length);
    habits.push(`You play about ${len} tracks per session.`);
    const moves: Record<string, number> = {};
    for (const s of summaries) for (const [k, v] of Object.entries(s.keyMoves)) moves[k] = (moves[k] ?? 0) + v;
    const totalMoves = Object.values(moves).reduce((a, b) => a + b, 0);
    if (totalMoves) {
      const fav = Object.entries(moves).filter(([k]) => k !== 'clash' && k !== 'unknown').sort((a, b) => b[1] - a[1])[0];
      if (fav) habits.push(`Your favourite key move is "${fav[0]}" (${Math.round((fav[1] / totalMoves) * 100)}% of mixes).`);
      if (moves.clash) habits.push(`${Math.round((moves.clash / totalMoves) * 100)}% of your mixes clash in key. plan_transitions can suggest how to handle those.`);
    }
  }
  return { totalSessions: brain.sessions.length, sessions: summaries, signatureTransitions: signature, goTo, restingFavourites: resting, unplayedGems: gems, habits };
}

/** Energy and BPM curves of a past gig, to plan a new set with the same shape. */
export function gigTemplate(brain: DjBrain, s: GigTrackSession): { energyCurve: number[]; bpmCurve: number[]; length: number } {
  const ts = s.tracks.filter((t) => !t.isSample && t.bpm > 0);
  const first = ts[0]?.bpm ?? 0;
  return {
    energyCurve: ts.map((t) => brain.energy(t).level),
    // keep BPMs in the same octave as the opener so half/double time doesn't zig-zag the curve
    bpmCurve: ts.map((t) => (first ? matchedBpm(first, t.bpm) : t.bpm)),
    length: ts.length,
  };
}

// ------------------------------------------------------------------ duplicates

export interface DuplicateGroup {
  /** exact: same recording imported more than once. versions: edits/mixes of the same song. */
  kind: 'exact' | 'versions';
  artist: string;
  title: string;
  tracks: Track[];
  /** Suggested copy to keep (exact duplicates only) */
  keepId: string | null;
  why: string;
}

const VERSION_WORDS = /\b(original|extended|club|radio|edit|clean|dirty|explicit|mix|version|remaster(ed)?|mono|stereo|album|single|full length|intro|outro|short|long)\b/;
const REMIX_WORDS = /\b(remix|rework|re ?edit|dub|vip|bootleg|flip|refix|cover|live|instrumental|acapella|a cappella)\b/;

export function titleKey(title: string): string {
  // Single spaces and bounded brackets keep these patterns fast on any title.
  let t = title.toLowerCase().replace(/\s+/g, ' ');
  t = t.replace(/[([] ?(feat|ft)\.?[^)\]]{0,300}[)\]]/g, ' ').replace(/ (feat|ft)\.? .*$/g, ' ');
  t = t.replace(/[([]([^)\]]{0,300})[)\]]/g, (_m, inner: string) => {
    const n = norm(inner);
    return REMIX_WORDS.test(n) || !VERSION_WORDS.test(n) ? ` ${n} ` : ' ';
  });
  t = t.replace(/\s+/g, ' ').replace(/ - (original|extended|radio|club)( mix| edit| version)? ?$/i, ' ');
  return norm(t);
}

export function artistKey(artist: string): string {
  return norm(artist.replace(/\b(feat|ft|featuring|vs|x|and)\b\.?/gi, ',').replace(/[&+/]/g, ','))
    .split(' ')
    .filter(Boolean)
    .sort()
    .join(' ');
}

function keepScore(t: Track, playlists: (id: string) => number, cues: (id: string) => number = () => 0): number {
  const lossless = /wav|aiff|aif|flac|alac/i.test(t.path) ? 1 : 0;
  // Cues can't be moved between copies, so the copy with cues wins by a wide margin.
  return t.playCount * 2 + t.rating * 3 + playlists(t.id) * 4 + Math.min(t.bitrate, 1411) / 320 + lossless * 2 + (t.analysed ? 1 : 0) + (cues(t.id) > 0 ? 1000 + cues(t.id) : 0);
}

/** Finds the same song imported more than once, and multiple versions of one song. */
export function findDuplicates(tracks: readonly Track[], opts: { playlistCount?: (id: string) => number; cueCount?: (id: string) => number } = {}): DuplicateGroup[] {
  const pc = opts.playlistCount ?? (() => 0);
  const cc = opts.cueCount ?? (() => 0);
  const groups = new Map<string, Track[]>();
  for (const t of tracks) {
    if (t.isSample || !t.title) continue;
    const k = `${artistKey(t.artist)}|${titleKey(t.title)}`;
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }
  const byPath = new Map<string, Track[]>();
  for (const t of tracks) if (t.path) (byPath.get(t.path.toLowerCase()) ?? byPath.set(t.path.toLowerCase(), []).get(t.path.toLowerCase())!).push(t);

  const out: DuplicateGroup[] = [];
  const seen = new Set<string>();
  for (const g of byPath.values()) {
    if (g.length < 2) continue;
    const keep = [...g].sort((a, b) => keepScore(b, pc, cc) - keepScore(a, pc, cc))[0]!;
    g.forEach((t) => seen.add(t.id));
    out.push({ kind: 'exact', artist: g[0]!.artist, title: g[0]!.title, tracks: g, keepId: keep.id, why: 'Same file imported more than once.' });
  }
  for (const g of groups.values()) {
    const rest = g.filter((t) => !seen.has(t.id));
    if (rest.length < 2) continue;
    // cluster by duration (±2 s)
    const clusters: Track[][] = [];
    for (const t of [...rest].sort((a, b) => a.durationSec - b.durationSec)) {
      const c = clusters[clusters.length - 1];
      if (c && Math.abs(c[0]!.durationSec - t.durationSec) <= 2) c.push(t);
      else clusters.push([t]);
    }
    for (const c of clusters) {
      if (c.length < 2) continue;
      const keep = [...c].sort((a, b) => keepScore(b, pc, cc) - keepScore(a, pc, cc))[0]!;
      const why = [cc(keep.id) ? `Keep the copy with your cues (${cc(keep.id)})` : `Keep the copy with ${keep.playCount} plays`, keep.bitrate ? `${keep.bitrate} kbps` : '', pc(keep.id) ? `in ${pc(keep.id)} playlist(s)` : ''].filter(Boolean).join(', ');
      out.push({ kind: 'exact', artist: c[0]!.artist, title: c[0]!.title, tracks: c, keepId: keep.id, why: `Same length, same song. ${why}.` });
    }
    if (clusters.length > 1) {
      out.push({ kind: 'versions', artist: g[0]!.artist, title: g[0]!.title, tracks: rest, keepId: null, why: 'Different lengths: probably an extended mix and a radio edit. Keep both if you use both.' });
    }
  }
  return out.sort((a, b) => (a.kind === b.kind ? b.tracks.length - a.tracks.length : a.kind === 'exact' ? -1 : 1));
}

// ------------------------------------------------------------------ cleanup suggestions

export interface CleanupItem {
  kind: 'genre-spelling' | 'artist-spelling' | 'bpm-octave' | 'low-bitrate' | 'archive-candidates' | 'no-genre' | 'no-key';
  title: string;
  count: number;
  detail: string;
  examples: Array<{ id?: string; text: string }>;
}

export function cleanupSuggestions(tracks: readonly Track[], opts: { inAnyPlaylist?: (id: string) => boolean; today?: string; examples?: number } = {}): CleanupItem[] {
  const ex = opts.examples ?? 8;
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const real = tracks.filter((t) => !t.isSample);
  const out: CleanupItem[] = [];

  const spellings = (field: 'genre' | 'artist'): Array<{ variants: string[]; count: number }> => {
    const m = new Map<string, Map<string, number>>();
    for (const t of real) {
      const v = t[field].trim();
      if (!v) continue;
      const k = norm(v).replace(/\s+/g, '').replace(/^the/, '');
      const inner = m.get(k) ?? new Map<string, number>();
      inner.set(v, (inner.get(v) ?? 0) + 1);
      m.set(k, inner);
    }
    return [...m.values()]
      .filter((x) => x.size > 1)
      .map((x) => ({ variants: [...x.entries()].sort((a, b) => b[1] - a[1]).map(([v, n]) => `${v} (${n})`), count: [...x.values()].reduce((a, b) => a + b, 0) }))
      .sort((a, b) => b.count - a.count);
  };
  const g = spellings('genre');
  if (g.length) out.push({ kind: 'genre-spelling', title: 'Same genre spelled different ways', count: g.length, detail: 'Merging these makes filtering and crates reliable.', examples: g.slice(0, ex).map((x) => ({ text: x.variants.join(' · ') })) });
  const a = spellings('artist');
  if (a.length) out.push({ kind: 'artist-spelling', title: 'Same artist spelled different ways', count: a.length, detail: 'Pick one spelling so artist searches find everything.', examples: a.slice(0, ex).map((x) => ({ text: x.variants.join(' · ') })) });

  const octave = real.filter((t) => {
    const gc = genreClass(t.genre);
    if (!gc || !t.bpm) return false;
    const off = Math.abs(t.bpm - gc.bpm) / gc.bpm;
    const offHalf = Math.abs(t.bpm * 2 - gc.bpm) / gc.bpm;
    const offDouble = Math.abs(t.bpm / 2 - gc.bpm) / gc.bpm;
    return off > 0.3 && Math.min(offHalf, offDouble) < 0.12;
  });
  if (octave.length) out.push({ kind: 'bpm-octave', title: 'BPM probably detected at half or double time', count: octave.length, detail: 'Fix the beat grid in Rekordbox (×2 or ÷2) so sync and suggestions work.', examples: octave.slice(0, ex).map((t) => ({ id: t.id, text: `${t.artist} – ${t.title}: ${t.bpm} BPM, ${t.genre} is usually ~${genreClass(t.genre)!.bpm}` })) });

  const low = real.filter((t) => t.bitrate > 0 && t.bitrate < 256 && !/wav|aif|flac|alac/i.test(t.path));
  if (low.length) out.push({ kind: 'low-bitrate', title: 'Low-bitrate files (under 256 kbps)', count: low.length, detail: 'These can sound thin on a club system. Worth replacing the ones you play.', examples: low.sort((x, y) => y.playCount - x.playCount).slice(0, ex).map((t) => ({ id: t.id, text: `${t.artist} – ${t.title} (${t.bitrate} kbps, ${t.playCount} plays)` })) });

  const inPl = opts.inAnyPlaylist ?? (() => true);
  const stale = real.filter((t) => !t.playCount && !t.rating && t.dateAdded && daysBetween(t.dateAdded, today) > 365 && !inPl(t.id));
  if (stale.length) out.push({ kind: 'archive-candidates', title: 'Untouched for over a year', count: stale.length, detail: 'Never played, unrated and in no playlist. Candidates for an archive playlist to declutter.', examples: stale.slice(0, ex).map((t) => ({ id: t.id, text: `${t.artist} – ${t.title} (added ${t.dateAdded})` })) });

  const noGenre = real.filter((t) => !t.genre);
  if (noGenre.length) out.push({ kind: 'no-genre', title: 'No genre', count: noGenre.length, detail: 'Genre drives energy estimates and crates.', examples: noGenre.slice(0, ex).map((t) => ({ id: t.id, text: `${t.artist} – ${t.title}` })) });
  const noKey = real.filter((t) => !t.camelot);
  if (noKey.length) out.push({ kind: 'no-key', title: 'No key', count: noKey.length, detail: 'Analyse these in Rekordbox to unlock harmonic mixing.', examples: noKey.slice(0, ex).map((t) => ({ id: t.id, text: `${t.artist} – ${t.title}` })) });
  return out;
}

// ------------------------------------------------------------------ smart crates

export interface Crate {
  id: string;
  name: string;
  description: string;
  tracks: Track[];
}

/** Orders tracks around the Camelot wheel so neighbours mix harmonically. */
export function harmonicOrder(tracks: Track[]): Track[] {
  return [...tracks].sort((a, b) => {
    const ka = a._key ? a._key.number * 2 + (a._key.letter === 'B' ? 1 : 0) : 99;
    const kb = b._key ? b._key.number * 2 + (b._key.letter === 'B' ? 1 : 0) : 99;
    return ka - kb || a.bpm - b.bpm;
  });
}

export function smartCrates(brain: DjBrain, opts: { today?: string; max?: number } = {}): Crate[] {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const max = opts.max ?? 60;
  const real = brain.tracks.filter((t) => !t.isSample);
  const crates: Crate[] = [];
  const push = (id: string, name: string, description: string, list: Track[], order = true): void => {
    if (list.length >= 3) crates.push({ id, name, description, tracks: (order ? harmonicOrder(list.slice(0, max)) : list.slice(0, max)) });
  };

  const fresh = real.filter((t) => !t.playCount && brain.sessionsPlayed(t.id) === 0 && t.dateAdded && daysBetween(t.dateAdded, today) <= 60).sort((a, b) => (b.dateAdded ?? '').localeCompare(a.dateAdded ?? ''));
  push('fresh', 'Fresh & unplayed', 'Added in the last 60 days and not played out yet.', fresh, false);

  const gems = real
    .filter((t) => t.rating >= 4 && (!brain.lastPlayed(t.id) || daysBetween(brain.lastPlayed(t.id)!, today) > 180))
    .sort((a, b) => b.rating - a.rating || b.playCount - a.playCount);
  push('forgotten-gems', 'Forgotten gems', 'Rated 4★+ but not played in the last 6 months.', gems);

  const peak = real.filter((t) => brain.energy(t).level >= 7.5).sort((a, b) => b.playCount + brain.sessionsPlayed(b.id) * 3 + b.rating - (a.playCount + brain.sessionsPlayed(a.id) * 3 + a.rating));
  push('peak-weapons', 'Peak-time weapons', 'Highest-energy tracks, most-played first.', peak);

  const warm = real.filter((t) => brain.energy(t).level <= 4.5).sort((a, b) => b.rating - a.rating || b.playCount - a.playCount);
  push('warm-up', 'Warm-up selectors', 'Low-energy tracks for opening slots.', warm);

  // genre × 4-BPM band clusters
  const clusters = new Map<string, Track[]>();
  for (const t of real) {
    const gc = genreClass(t.genre);
    if (!gc || !t.bpm) continue;
    const b = foldToward(gc.bpm, t.bpm);
    const band = Math.floor(b / 4) * 4;
    const k = `${gc.name}|${band}`;
    (clusters.get(k) ?? clusters.set(k, []).get(k)!).push(t);
  }
  [...clusters.entries()]
    .filter(([, l]) => l.length >= 8)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 8)
    .forEach(([k, l]) => {
      const [name, band] = k.split('|') as [string, string];
      push(`style-${norm(name).replace(/\s+/g, '-')}-${band}`, `${name} ${band}–${Number(band) + 4}`, `${l.length} ${name} tracks around ${band}–${Number(band) + 4} BPM, in harmonic order.`, l.sort((a, b) => b.rating - a.rating));
    });
  return crates;
}

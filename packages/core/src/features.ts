/**
 * Audio features from Rekordbox's own analysis files, and "sounds like"
 * similarity built on them.
 *
 * Rekordbox already analyses every track: the overview waveform (PWAV), the
 * colour detail waveform (PWV5, whose red/green/blue are roughly low/mid/high
 * frequency energy), Rekordbox 7's 3-band waveforms (PWV6 in .2EX), the beat
 * grid (PQTZ) and the phrase analysis (PSSI). Turning those into a small
 * feature vector per track gives a similarity that follows how a track
 * actually sounds (bass weight, brightness, density, dynamics, structure)
 * instead of only its tags. No audio is decoded, so it stays fast.
 *
 * Formats: https://djl-analysis.deepsymmetry.org/rekordbox-export-analysis/anlz.html
 */
import { promises as fsp } from 'node:fs';
import { anlzTags, parseAnlz, type Mood } from './anlz.js';
import { genreClass, matchedBpm, DjBrain } from './dj.js';
import { harmonicScore, tempoDistance } from './keys.js';
import { normalise, toPublic, type PublicTrack, type RekordboxLibrary, type Track } from './library.js';

/** Low/mid/high energy over time, from PWV6 (3-band) or PWV5 (colour), 0–1 each. */
export interface BandProfile {
  source: '3-band' | 'colour';
  low: number[];
  mid: number[];
  high: number[];
}

/** Reads the 3-band overview (Rekordbox 7 .2EX PWV6: mid, high, low bytes per column). */
export function parseThreeBand(buf: Buffer | null): BandProfile | null {
  if (!buf) return null;
  for (const t of anlzTags(buf)) {
    if (t.type !== 'PWV6') continue;
    const stride = buf.readUInt32BE(t.start + 12);
    const n = buf.readUInt32BE(t.start + 16);
    if (stride !== 3 || !n) continue;
    const o = t.start + t.lenHeader;
    const low: number[] = [];
    const mid: number[] = [];
    const high: number[] = [];
    for (let i = 0; i < n && o + i * 3 + 2 < t.start + t.lenTag; i++) {
      mid.push(buf[o + i * 3]! / 255);
      high.push(buf[o + i * 3 + 1]! / 255);
      low.push(buf[o + i * 3 + 2]! / 255);
    }
    const peak = Math.max(1e-6, ...low, ...mid, ...high);
    const scale = (a: number[]) => a.map((v) => v / peak);
    return { source: '3-band', low: scale(low), mid: scale(mid), high: scale(high) };
  }
  return null;
}

/**
 * Reads the colour detail waveform (.EXT PWV5, 150 entries a second) and folds
 * it into `columns` columns of low (red), mid (green) and high (blue) energy,
 * each weighted by the column's height.
 */
export function parseColourBands(buf: Buffer | null, columns = 400): BandProfile | null {
  if (!buf) return null;
  for (const t of anlzTags(buf)) {
    if (t.type !== 'PWV5') continue;
    const n = buf.readUInt32BE(t.start + 16);
    const o = t.start + t.lenHeader;
    const count = Math.min(n, Math.floor((t.start + t.lenTag - o) / 2));
    if (count < columns) return null;
    const low = new Array<number>(columns).fill(0);
    const mid = new Array<number>(columns).fill(0);
    const high = new Array<number>(columns).fill(0);
    const per = count / columns;
    // Sample every 4th entry: plenty for a 400-column profile and 4× less work.
    for (let i = 0; i < count; i += 4) {
      const v = buf.readUInt16BE(o + i * 2);
      const h = ((v >> 2) & 0x1f) / 31;
      const c = Math.min(columns - 1, Math.floor(i / per));
      low[c]! += (((v >> 13) & 7) / 7) * h;
      mid[c]! += (((v >> 10) & 7) / 7) * h;
      high[c]! += (((v >> 7) & 7) / 7) * h;
    }
    const peak = Math.max(1e-6, ...low, ...mid, ...high);
    const scale = (a: number[]) => a.map((v) => v / peak);
    return { source: 'colour', low: scale(low), mid: scale(mid), high: scale(high) };
  }
  return null;
}

/** A compact description of how a track sounds, from its analysis files. */
export interface AudioFeatures {
  /** Mean overview loudness, 0–1 */
  loudness: number;
  /** Spread of loudness over the track (higher = more dynamic) */
  dynamics: number;
  /** Share of the track that is much quieter than its body (breakdowns, intro/outro) */
  quietShare: number;
  /** Share of energy in lows / mids / highs (sum to 1), when band data exists */
  low: number | null;
  mid: number | null;
  high: number | null;
  /** How much the bass comes and goes (std of the low band) */
  bassMovement: number | null;
  /** Fraction of the track before it reaches full energy */
  introShare: number;
  /** Fraction of the track after it leaves full energy */
  outroShare: number;
  /** Beat grid tempo spread, BPM (0 = rock-solid electronic grid) */
  tempoDrift: number;
  /** Rekordbox phrase mood */
  mood: Mood | null;
  /** Number of phrases per minute (busy arrangement vs long builds) */
  phraseRate: number | null;
  bandSource: BandProfile['source'] | null;
}

function mean(a: number[]): number {
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
}
function std(a: number[]): number {
  const m = mean(a);
  return Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
}
function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)]!;
}

/** Computes features from the contents of a track's analysis files. */
export function audioFeatures(dat: Buffer | null, ext: Buffer | null, ex2: Buffer | null, durationSec: number): AudioFeatures | null {
  const a = parseAnlz(dat, ext);
  const wave = a.waveform;
  if (wave.length < 20) return null;
  const body = median(wave.filter((v) => v > 0.05)) || 0.5;
  const loud = (v: number) => v >= body * 0.8;
  const first = wave.findIndex(loud);
  let last = wave.length - 1;
  while (last > 0 && !loud(wave[last]!)) last--;
  const bands = parseThreeBand(ex2) ?? parseColourBands(ext);
  let low: number | null = null;
  let mid: number | null = null;
  let high: number | null = null;
  let bassMovement: number | null = null;
  if (bands) {
    const l = mean(bands.low);
    const m = mean(bands.mid);
    const h = mean(bands.high);
    const sum = l + m + h || 1;
    low = l / sum;
    mid = m / sum;
    high = h / sum;
    bassMovement = std(bands.low);
  }
  const bpms = a.beats.map((b) => b.bpm).filter((b) => b > 0);
  const minutes = durationSec > 0 ? durationSec / 60 : null;
  return {
    loudness: mean(wave),
    dynamics: std(wave),
    quietShare: wave.filter((v) => v < body * 0.5).length / wave.length,
    low,
    mid,
    high,
    bassMovement,
    introShare: Math.max(0, first) / wave.length,
    outroShare: (wave.length - 1 - last) / wave.length,
    tempoDrift: bpms.length > 1 ? Math.max(...bpms) - Math.min(...bpms) : 0,
    mood: a.mood,
    phraseRate: minutes && a.phrases.length ? a.phrases.length / minutes : null,
    bandSource: bands?.source ?? null,
  };
}

// ------------------------------------------------------------------ library-level cache

const featureCache = new WeakMap<readonly Track[], Map<string, AudioFeatures | null>>();

async function readOpt(path: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(path);
  } catch {
    return null;
  }
}

/** Features for a track (cached per library snapshot); null when it has no usable analysis. */
export async function trackFeatures(lib: RekordboxLibrary, id: string): Promise<AudioFeatures | null> {
  const all = lib.allTracks();
  let cache = featureCache.get(all);
  if (!cache) featureCache.set(all, (cache = new Map()));
  if (cache.has(id)) return cache.get(id)!;
  const t = lib.track(id);
  const files = lib.anlzFiles(id);
  let f: AudioFeatures | null = null;
  if (t && files) {
    const [dat, ext, ex2] = await Promise.all([readOpt(files.dat), readOpt(files.ext), readOpt(files.ex2)]);
    try {
      f = audioFeatures(dat, ext, ex2, t.durationSec);
    } catch {
      f = null;
    }
  }
  cache.set(id, f);
  return f;
}

/** Loads features for many tracks with bounded parallelism. */
export async function loadFeatures(lib: RekordboxLibrary, ids: string[], concurrency = 24): Promise<Map<string, AudioFeatures>> {
  const out = new Map<string, AudioFeatures>();
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
      while (i < ids.length) {
        const id = ids[i++]!;
        const f = await trackFeatures(lib, id);
        if (f) out.set(id, f);
      }
    }),
  );
  return out;
}

// ------------------------------------------------------------------ similarity

/** Numeric vector used for distance (band shares fall back to neutral when missing). */
function vector(f: AudioFeatures): number[] {
  return [
    f.loudness,
    f.dynamics,
    f.quietShare,
    f.low ?? 1 / 3,
    f.mid ?? 1 / 3,
    f.high ?? 1 / 3,
    f.bassMovement ?? 0.2,
    f.introShare,
    f.outroShare,
    Math.min(f.tempoDrift, 10) / 10,
    f.mood === 'high' ? 1 : f.mood === 'low' ? 0 : 0.5,
    Math.min(f.phraseRate ?? 2, 6) / 6,
  ];
}
// How much each feature counts: sound (bands, loudness) most, structure less.
const WEIGHTS = [1.2, 1, 0.8, 1.6, 1.2, 1.4, 1, 0.5, 0.5, 0.6, 0.6, 0.5];

export interface SimilarTrack {
  track: PublicTrack;
  /** 0–1, higher is more alike */
  similarity: number;
  /** Part of the similarity that comes from the audio analysis */
  soundMatch: number;
  mixable: boolean;
  why: string;
}

export interface SimilarOptions {
  limit?: number;
  /** Only tracks you could mix from the seed (key-compatible and within this tempo shift, %) */
  mixableOnly?: boolean;
  maxTempoShiftPct?: number;
  /** Weight of tags (genre, energy, label) vs sound, 0–1. Default 0.25. */
  tagWeight?: number;
  /** Restrict to these ids (a playlist, a search result) */
  poolIds?: string[];
  /** Most candidates to analyse (closest tempo first). Default 1500. */
  maxScan?: number;
}

function describeDiff(seed: AudioFeatures, f: AudioFeatures): string {
  const bits: string[] = [];
  if (seed.low !== null && f.low !== null) {
    const d = f.low - seed.low;
    bits.push(Math.abs(d) < 0.03 ? 'same bass weight' : d > 0 ? 'heavier low end' : 'lighter low end');
    const h = (f.high ?? 0) - (seed.high ?? 0);
    if (Math.abs(h) >= 0.04) bits.push(h > 0 ? 'brighter' : 'darker');
  }
  const dyn = f.dynamics - seed.dynamics;
  bits.push(Math.abs(dyn) < 0.03 ? 'similar dynamics' : dyn > 0 ? 'more breakdowns' : 'more driving');
  if (seed.mood && f.mood === seed.mood) bits.push(`same ${f.mood}-mood phrasing`);
  return bits.join(', ');
}

/**
 * Tracks that sound like `seedId`, from Rekordbox's analysis data, lightly
 * blended with tags. Candidates without analysis files are skipped.
 */
export async function similarTracks(lib: RekordboxLibrary, seedId: string, opts: SimilarOptions = {}): Promise<{ seed: PublicTrack; analysed: number; results: SimilarTrack[]; note?: string }> {
  const seed = lib.track(seedId);
  if (!seed) throw new Error(`Unknown track ${seedId}`);
  const seedF = await trackFeatures(lib, seed.id);
  const brain = DjBrain.for(lib);
  const maxShift = opts.maxTempoShiftPct ?? 8;
  const tagW = Math.min(1, Math.max(0, opts.tagWeight ?? 0.25));
  const pool = (opts.poolIds ? opts.poolIds.map((id) => lib.track(id)).filter((t): t is Track => !!t) : lib.allTracks()).filter((t) => t.id !== seed.id && !t.isSample);
  // Analyse the closest tempos first, so huge libraries stay quick.
  const ranked = [...pool].sort((a, b) => tempoDistance(seed.bpm, a.bpm) - tempoDistance(seed.bpm, b.bpm)).slice(0, opts.maxScan ?? 1500);
  const feats = seedF ? await loadFeatures(lib, ranked.map((t) => t.id)) : new Map<string, AudioFeatures>();

  // z-normalise each dimension over the candidates so no feature dominates.
  const vecs = [...feats.values()].map(vector);
  const dims = WEIGHTS.length;
  const sd = Array.from({ length: dims }, (_, d) => std(vecs.map((v) => v[d]!)) || 1);
  const sv = seedF ? vector(seedF) : null;
  const dist = (v: number[]): number => {
    let s = 0;
    let w = 0;
    for (let d = 0; d < dims; d++) {
      s += WEIGHTS[d]! * ((v[d]! - sv![d]!) / sd[d]!) ** 2;
      w += WEIGHTS[d]!;
    }
    return Math.sqrt(s / w);
  };

  const seedGenre = genreClass(seed.genre);
  const seedEnergy = brain.energy(seed).level;
  const results: SimilarTrack[] = [];
  for (const t of ranked) {
    const shift = tempoDistance(seed.bpm, t.bpm);
    const h = harmonicScore(seed._key, t._key);
    const mixable = shift <= maxShift && h > 0;
    if (opts.mixableOnly && !mixable) continue;
    const f = feats.get(t.id);
    if (sv && !f) continue;
    const sound = f && sv ? Math.exp(-dist(vector(f))) : 0;
    const gc = genreClass(t.genre);
    let tag = 0;
    if (seed.genre && t.genre && normalise(seed.genre) === normalise(t.genre)) tag += 0.45;
    else if (seedGenre && gc && seedGenre.name === gc.name) tag += 0.3;
    tag += 0.3 * (1 - Math.min(1, Math.abs(brain.energy(t).level - seedEnergy) / 4));
    if (seed.label && seed.label === t.label) tag += 0.1;
    tag += 0.15 * (1 - Math.min(1, tempoDistance(seed.bpm, matchedBpm(seed.bpm, t.bpm)) / 10));
    const similarity = sv ? (1 - tagW) * sound + tagW * tag : tag;
    const why = f && seedF ? describeDiff(seedF, f) : 'tags only (no analysis data)';
    results.push({ track: toPublic(t), similarity: Math.round(similarity * 1000) / 1000, soundMatch: Math.round(sound * 1000) / 1000, mixable, why });
  }
  results.sort((a, b) => b.similarity - a.similarity);
  return {
    seed: toPublic(seed),
    analysed: feats.size,
    results: results.slice(0, Math.min(opts.limit ?? 10, 50)),
    note: seedF ? undefined : "This track has no Rekordbox analysis files, so similarity uses tags only. Analyse it in Rekordbox for a sound-based match.",
  };
}

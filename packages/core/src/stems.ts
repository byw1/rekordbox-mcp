/**
 * Stems and loops awareness.
 *
 * - Loops: saved loops and hot-cue loops from the library, with their length
 *   in beats (from the beat grid).
 * - Stem versions: acapellas, instrumentals, dubs, drum tools and Native
 *   Instruments .stem files in the library, paired with the full track.
 * - Stem-friendly sections: where the bass drops out or the track is only
 *   drums, from Rekordbox 7's 3-band waveform (or the colour waveform), so you
 *   know where Rekordbox 7's live STEMS (vocal / inst / bass / drums) or an
 *   acapella will sit cleanly.
 * - Mashup pairs: acapellas that fit over instrumentals or full tracks by key and tempo.
 */
import { promises as fsp } from 'node:fs';
import { artistKey, titleKey } from './dj.js';
import { parseColourBands, parseThreeBand, type BandProfile } from './features.js';
import { harmonicMove, harmonicScore, tempoDistance, type HarmonicMove } from './keys.js';
import { toPublic, type PublicTrack, type RekordboxLibrary, type Track } from './library.js';

export type StemKind = 'acapella' | 'instrumental' | 'dub' | 'drums' | 'bass' | 'stem-file';

const STEM_RES: Array<[StemKind, RegExp]> = [
  ['acapella', /\b(a ?cappella|a ?capella|acapella|acca|vocals? only|vox only|vocal stem|isolated vocals?)\b/i],
  ['instrumental', /\b(instrumental|inst\.?(?=\s*[)\]]|$)|no vocals?|karaoke)\b/i],
  ['dub', /\b(dub mix|dub version|dub)\b/i],
  ['drums', /\b(drum tool|drums? only|beat tool|dj tool|percussion tool|drum stem|tool mix)\b/i],
  ['bass', /\b(bass(line)? only|bass stem)\b/i],
];

/** What kind of stem/version a track is, from its title, mix name and file name. */
export function stemKind(t: Pick<Track, 'title' | 'path'>): StemKind | null {
  const file = t.path.split(/[\\/]/).pop() ?? '';
  if (/\.stem\.(mp4|m4a)$/i.test(file)) return 'stem-file';
  const text = `${t.title} ${file.replace(/\.[^.]+$/, '')}`;
  for (const [kind, re] of STEM_RES) if (re.test(text)) return kind;
  return null;
}

export interface StemVersion {
  kind: StemKind;
  track: PublicTrack;
}

/** Groups stem versions with the full track they belong to (same artist and base title). */
export function stemVersions(tracks: readonly Track[]): Array<{ song: string; original: PublicTrack | null; versions: StemVersion[] }> {
  const groups = new Map<string, { original: Track | null; versions: StemVersion[]; label: string }>();
  const base = (title: string) => titleKey(title.replace(/\s*[([][^)\]]*[)\]]/g, ' ').replace(/\s+-\s+[^-]*(mix|edit|version|acapella|instrumental|dub)\s*$/i, ''));
  const key = (t: Track) => `${artistKey(t.artist)}|${base(t.title)}`;
  for (const t of tracks) {
    if (t.isSample) continue;
    const k = stemKind(t);
    const g = groups.get(key(t)) ?? { original: null, versions: [], label: t.artist ? `${t.artist} – ${t.title.replace(/\s*[([].*$/, '')}` : t.title };
    if (k) g.versions.push({ kind: k, track: toPublic(t) });
    else if (!g.original) g.original = t;
    groups.set(key(t), g);
  }
  return [...groups.values()]
    .filter((g) => g.versions.length)
    .map((g) => ({ song: g.label, original: g.original ? toPublic(g.original) : null, versions: g.versions }))
    .sort((a, b) => a.song.localeCompare(b.song));
}

export interface LoopInfo {
  slot: string | null;
  kind: 'hot' | 'memory';
  startMs: number;
  endMs: number;
  lengthMs: number;
  /** Length in beats at the track's tempo (rounded to the nearest 1/4 beat) */
  beats: number | null;
  comment: string;
}

/** Loop length in beats: snapped to a standard loop size (1/4 … 64) when within 3%, else to the nearest 1/4 beat. */
export function loopBeats(lengthMs: number, bpm: number): number {
  const beats = lengthMs / (60000 / bpm);
  for (const std of [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64]) if (Math.abs(beats - std) / std <= 0.03) return std;
  return Math.round(beats * 4) / 4;
}

/** The track's saved loops (hot-cue loops and memory loops). */
export function trackLoops(lib: RekordboxLibrary, id: string): LoopInfo[] {
  const t = lib.track(id);
  const bpm = t?.bpm ?? 0;
  return lib
    .cues(id)
    .filter((c) => c.loopEndMs !== null && c.loopEndMs > c.timeMs)
    .map((c) => {
      const len = c.loopEndMs! - c.timeMs;
      return { slot: c.slot, kind: c.kind, startMs: c.timeMs, endMs: c.loopEndMs!, lengthMs: len, beats: bpm ? loopBeats(len, bpm) : null, comment: c.comment };
    });
}

export interface StemSection {
  kind: 'no-bass' | 'drums-only' | 'full' | 'quiet';
  startMs: number;
  endMs: number;
  hint: string;
}

/**
 * Splits a track into stem-relevant sections from its band profile:
 * bass out (breakdowns: drop the vocal or bring in another bassline), drums
 * only (mostly highs, little mid: lay an acapella on top), and quiet parts.
 */
export function stemSections(bands: BandProfile, durationSec: number, minSec = 8): StemSection[] {
  const n = bands.low.length;
  if (!n || !(durationSec > 0)) return [];
  const msPer = (durationSec * 1000) / n;
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const lowRef = avg(bands.low) || 1e-6;
  const midRef = avg(bands.mid) || 1e-6;
  const label = (i: number): StemSection['kind'] => {
    const l = bands.low[i]! / lowRef;
    const m = bands.mid[i]! / midRef;
    const total = bands.low[i]! + bands.mid[i]! + bands.high[i]!;
    if (total < 0.12) return 'quiet';
    if (l < 0.35) return 'no-bass';
    if (m < 0.45 && l >= 0.6) return 'drums-only';
    return 'full';
  };
  const out: StemSection[] = [];
  let start = 0;
  let cur = label(0);
  const hints: Record<StemSection['kind'], string> = {
    'no-bass': 'Bass is out: a clean spot to swap basslines or bring in the next track’s bass stem.',
    'drums-only': 'Mostly drums: lay an acapella or vocal stem over it.',
    quiet: 'Quiet section (intro, outro or break).',
    full: 'Full mix.',
  };
  for (let i = 1; i <= n; i++) {
    const k = i < n ? label(i) : null;
    if (k === cur) continue;
    const s = { kind: cur, startMs: Math.round(start * msPer), endMs: Math.round(i * msPer), hint: hints[cur] };
    if (s.endMs - s.startMs >= minSec * 1000 || cur === 'full') {
      const prev = out[out.length - 1];
      if (prev && prev.kind === s.kind) prev.endMs = s.endMs;
      else out.push(s);
    } else if (out.length) out[out.length - 1]!.endMs = s.endMs;
    else out.push({ ...s, kind: 'full', hint: hints.full });
    start = i;
    if (k) cur = k;
  }
  return out;
}

async function readOpt(path: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(path);
  } catch {
    return null;
  }
}

/** The track's band profile (3-band from .2EX when present, else the colour waveform). */
export async function trackBands(lib: RekordboxLibrary, id: string): Promise<BandProfile | null> {
  const files = lib.anlzFiles(id);
  if (!files) return null;
  const ex2 = await readOpt(files.ex2);
  const three = parseThreeBand(ex2);
  if (three) return three;
  return parseColourBands(await readOpt(files.ext));
}

export interface MashupPair {
  vocal: PublicTrack;
  bed: PublicTrack;
  keyMove: HarmonicMove | null;
  tempoShiftPct: number;
  score: number;
}

/**
 * Acapellas (or tracks you'd use for their vocal) that fit over instrumentals,
 * dubs, drum tools or any full track, by key and tempo.
 */
export function mashupPairs(tracks: readonly Track[], opts: { vocalIds?: string[]; limit?: number; maxTempoShiftPct?: number } = {}): MashupPair[] {
  const max = opts.maxTempoShiftPct ?? 5;
  const vocals = opts.vocalIds?.length ? tracks.filter((t) => opts.vocalIds!.includes(t.id)) : tracks.filter((t) => stemKind(t) === 'acapella');
  const beds = tracks.filter((t) => !t.isSample && t.bpm > 0 && stemKind(t) !== 'acapella');
  const out: MashupPair[] = [];
  for (const v of vocals) {
    if (!v.bpm) continue;
    for (const b of beds) {
      if (b.id === v.id || titleKey(b.title) === titleKey(v.title)) continue;
      const shift = tempoDistance(v.bpm, b.bpm);
      if (shift > max) continue;
      const h = harmonicScore(v._key, b._key);
      if (h < 0.6) continue;
      const kind = stemKind(b);
      const bedBonus = kind === 'instrumental' || kind === 'dub' || kind === 'drums' ? 0.15 : 0;
      out.push({ vocal: toPublic(v), bed: toPublic(b), keyMove: harmonicMove(v._key, b._key), tempoShiftPct: Math.round(shift * 10) / 10, score: Math.round((h * 0.6 + (1 - shift / max) * 0.25 + bedBonus) * 1000) / 1000 });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, opts.limit ?? 20);
}

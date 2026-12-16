/**
 * Key and BPM sanity checks: flags tracks Rekordbox probably misanalysed.
 *
 * Quick checks use only the library (genre vs tempo octave, keys written in
 * comments or file names by other tools, fractional tempos). Deep checks also
 * read each track's beat grid to find drifting grids and grids that no longer
 * match the stored BPM.
 */
import { genreClass, matchedBpm } from './dj.js';
import { camelotCode, parseKey } from './keys.js';
import { toPublic, type PublicTrack, type RekordboxLibrary, type Track } from './library.js';
import type { Beat } from './anlz.js';

export type CheckKind =
  | 'bpm-octave'
  | 'bpm-fraction'
  | 'bpm-tag-mismatch'
  | 'key-missing'
  | 'key-tag-mismatch'
  | 'grid-drift'
  | 'grid-bpm-mismatch'
  | 'not-analysed';

export interface AnalysisIssue {
  kind: CheckKind;
  severity: 'high' | 'medium' | 'low';
  track: PublicTrack;
  /** What looks wrong, in plain words */
  problem: string;
  /** What the value probably should be, when we can tell */
  suggestion?: string;
  fix: string;
}

const FIXES: Record<CheckKind, string> = {
  'bpm-octave': 'In Rekordbox, open the track, check the tempo by ear and use the grid menu’s “×2” or “/2” (or re-analyse with a narrower BPM range in Preferences → Analysis).',
  'bpm-fraction': 'Electronic tracks are almost always a whole BPM. Re-analyse the track, or set the grid by hand and round the tempo.',
  'bpm-tag-mismatch': 'Two analyses disagree. Play it against a known track; then fix the grid in Rekordbox or update the tag.',
  'key-missing': 'Right-click the track → Analyze Track, with key analysis turned on in Preferences → Analysis.',
  'key-tag-mismatch': 'Another tool wrote a different key. Check by ear (or with a keyboard) and keep the right one.',
  'grid-drift': 'Re-analyse with “Dynamic” beat grid turned off for this track (Preferences → Analysis → Track Analysis Mode), or lock the grid by hand.',
  'grid-bpm-mismatch': 'The stored BPM and the beat grid disagree, usually after an edit or a sync. Re-analyse the track.',
  'not-analysed': 'Right-click → Analyze Track in Rekordbox.',
};

const ELECTRONIC = /techno|house|trance|drum|bass|garage|breaks|dubstep|electro|edm|minimal|hard/i;

/** A tempo written in a comment, title or file name, like "128 BPM" or "[128]". */
export function taggedBpm(text: string): number | null {
  const m = /(?:^|[^\d.])(\d{2,3}(?:\.\d+)?)\s*bpm\b/i.exec(text) ?? /\[(\d{2,3})\]/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 60 && n <= 200 ? n : null;
}

/**
 * A key written in a comment, title or file name by another tool (Mixed In Key
 * "8A - Energy 6", "[Am]", "1A-128"). Returns its Camelot code.
 */
export function taggedKey(text: string): string | null {
  const cam = /(?:^|[\s\-_[(])(1[0-2]|[1-9])([AB])(?=$|[\s\-_\])/.,])/.exec(text);
  if (cam) return `${cam[1]}${cam[2]}`;
  const classic = /(?:^|[\s[(\-_])([A-G][#b♯♭]?)(m|min|maj)?(?=[\])])/.exec(text) ?? /\b(?:key\s*[:=]?\s*)([A-G][#b♯♭]?)\s*(m|min|minor|maj|major)?\b/i.exec(text);
  if (classic) return camelotCode(parseKey(`${classic[1]}${classic[2] ?? ''}`));
  return null;
}

export interface CheckOptions {
  /** Also read beat grids (slower; reads each track's analysis file) */
  deep?: boolean;
  /** Most tracks whose grid is read in deep mode (default 2000) */
  maxDeep?: number;
  kinds?: CheckKind[];
}

function isElectronic(t: Track): boolean {
  const gc = genreClass(t.genre);
  return gc ? !/Downtempo|Hip-Hop|Pop|Disco/.test(gc.name) : ELECTRONIC.test(t.genre);
}

/** Quick checks for one track, from library data only. */
export function quickChecks(t: Track): Omit<AnalysisIssue, 'fix'>[] {
  const out: Omit<AnalysisIssue, 'fix'>[] = [];
  const pub = toPublic(t);
  if (!t.analysed || !t.bpm) {
    out.push({ kind: 'not-analysed', severity: 'medium', track: pub, problem: 'Not analysed: no BPM or beat grid, so sync and suggestions can’t use it.' });
    return out;
  }
  const gc = genreClass(t.genre);
  if (gc) {
    const folded = matchedBpm(gc.bpm, t.bpm);
    const off = Math.abs(t.bpm - gc.bpm) / gc.bpm;
    const foldedOff = Math.abs(folded - gc.bpm) / gc.bpm;
    if (folded !== t.bpm && off > 0.3 && foldedOff <= 0.12) {
      out.push({ kind: 'bpm-octave', severity: 'high', track: pub, problem: `${t.bpm} BPM is unusual for ${t.genre} (usually about ${gc.bpm}); Rekordbox probably picked ${folded > t.bpm ? 'half' : 'double'} time.`, suggestion: `${Math.round(folded * 100) / 100} BPM` });
    }
  }
  if (isElectronic(t)) {
    const frac = Math.abs(t.bpm - Math.round(t.bpm));
    if (frac >= 0.15 && frac <= 0.85 && Math.abs(t.bpm * 2 - Math.round(t.bpm * 2)) > 0.1) {
      out.push({ kind: 'bpm-fraction', severity: 'low', track: pub, problem: `${t.bpm} BPM is not a whole number, which is rare for ${t.genre || 'electronic music'}; the grid may be slightly off.`, suggestion: `${Math.round(t.bpm)} BPM` });
    }
  }
  const text = [t.comment, t.title, t.path.split(/[\\/]/).pop() ?? ''].join(' | ');
  const tb = taggedBpm(text);
  if (tb && Math.abs(matchedBpm(t.bpm, tb) - t.bpm) / t.bpm > 0.015) {
    out.push({ kind: 'bpm-tag-mismatch', severity: 'medium', track: pub, problem: `Rekordbox says ${t.bpm} BPM but the track is tagged ${tb} BPM.`, suggestion: `${tb} BPM` });
  } else if (tb && Math.abs(tb - t.bpm) / t.bpm > 0.3) {
    out.push({ kind: 'bpm-octave', severity: 'high', track: pub, problem: `Rekordbox says ${t.bpm} BPM; the track is tagged ${tb} BPM (${tb > t.bpm ? 'double' : 'half'} time).`, suggestion: `${tb} BPM` });
  }
  if (!t.camelot) {
    out.push({ kind: 'key-missing', severity: 'medium', track: pub, problem: 'No key, so harmonic mixing can’t use it.' });
  } else {
    const tk = taggedKey(text);
    if (tk && tk !== t.camelot) {
      out.push({ kind: 'key-tag-mismatch', severity: 'medium', track: pub, problem: `Rekordbox says ${t.camelot} (${t.key}) but the track is tagged ${tk}.`, suggestion: tk });
    }
  }
  return out;
}

/** Grid checks from a track's beat grid. */
export function gridChecks(t: Track, beats: Beat[]): Omit<AnalysisIssue, 'fix'>[] {
  const out: Omit<AnalysisIssue, 'fix'>[] = [];
  if (beats.length < 16) return out;
  const pub = toPublic(t);
  const bpms = beats.map((b) => b.bpm).filter((b) => b > 0);
  const changes = bpms.filter((b, i) => i > 0 && Math.abs(b - bpms[i - 1]!) > 0.05).length;
  const lo = Math.min(...bpms);
  const hi = Math.max(...bpms);
  if (isElectronic(t) && changes >= 3 && hi - lo > 0.3) {
    out.push({ kind: 'grid-drift', severity: hi - lo > 2 ? 'high' : 'medium', track: pub, problem: `The beat grid changes tempo ${changes} times (${lo}–${hi} BPM); ${t.genre || 'this kind of track'} is normally fixed-tempo, so sync will drift.` });
  }
  const sorted = [...bpms].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)]!;
  if (Math.abs(matchedBpm(t.bpm, med) - t.bpm) / t.bpm > 0.01) {
    out.push({ kind: 'grid-bpm-mismatch', severity: 'medium', track: pub, problem: `The library says ${t.bpm} BPM but the beat grid runs at ${med} BPM.`, suggestion: `${med} BPM` });
  }
  return out;
}

export interface CheckReport {
  checked: number;
  deepChecked: number;
  issues: AnalysisIssue[];
  counts: Partial<Record<CheckKind, number>>;
}

/** Runs the checks over `tracks` (default: the whole library, without sampler sounds and streaming tracks). */
export async function checkAnalysis(lib: RekordboxLibrary, tracks?: readonly Track[], opts: CheckOptions = {}): Promise<CheckReport> {
  const list = (tracks ?? lib.allTracks()).filter((t) => !t.isSample && t.source === 'local');
  const raw: Omit<AnalysisIssue, 'fix'>[] = [];
  for (const t of list) raw.push(...quickChecks(t));
  let deep = 0;
  if (opts.deep) {
    const candidates = list.filter((t) => t.analysed && t.bpm > 0 && t.anlzPath).slice(0, opts.maxDeep ?? 2000);
    let i = 0;
    await Promise.all(
      Array.from({ length: Math.min(16, candidates.length) }, async () => {
        while (i < candidates.length) {
          const t = candidates[i++]!;
          const a = await lib.analysis(t.id).catch(() => null);
          if (!a) continue;
          deep++;
          raw.push(...gridChecks(t, a.beats));
        }
      }),
    );
  }
  const want = opts.kinds?.length ? new Set(opts.kinds) : null;
  const rank = { high: 0, medium: 1, low: 2 } as const;
  const issues = raw
    .filter((r) => !want || want.has(r.kind))
    .map((r) => ({ ...r, fix: FIXES[r.kind] }))
    .sort((a, b) => rank[a.severity] - rank[b.severity] || a.kind.localeCompare(b.kind));
  const counts: Partial<Record<CheckKind, number>> = {};
  for (const i of issues) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
  return { checked: list.length, deepChecked: deep, issues, counts };
}

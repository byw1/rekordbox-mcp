/**
 * One number for how gig-ready a library is, what is holding it back, and a
 * before-and-after image. Scores are remembered in the companion folder (never
 * in Rekordbox), so cleaning up has something to show for itself.
 */
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { cardFrame, rect, text, type CardPalette, type ShareCard } from './cards.js';
import { cleanupSuggestions, findDuplicates } from './dj.js';
import type { RekordboxLibrary, Track } from './library.js';
import { writeAtomic } from './shared.js';

export type HealthPartId = 'files' | 'analysed' | 'duplicates' | 'cues' | 'keys' | 'genres' | 'bpm' | 'quality' | 'organised' | 'spelling';

export interface HealthPart {
  id: HealthPartId;
  label: string;
  /** 0–100 */
  score: number;
  weight: number;
  /** Tracks (or spellings) that need attention */
  problems: number;
  /** Total points (out of 100) that fixing this part completely would add */
  gain: number;
  /** What is wrong and what to do about it, or null when it's fine */
  fix: string | null;
}

export interface HealthScore {
  score: number;
  grade: HealthGrade;
  tracks: number;
  parts: HealthPart[];
  notes: string[];
}

export type HealthGrade = 'Festival ready' | 'Club ready' | 'Getting there' | 'Needs work' | 'Rescue mission';

export interface HealthInput {
  tracks: readonly Track[];
  playlistCount: (id: string) => number;
  cueCount: (id: string) => number;
  /** Ids of tracks that were played out at least once */
  played: ReadonlySet<string>;
  /** Tracks whose audio file is gone, or null when files weren't checked */
  missingFiles: number | null;
}

/**
 * Weight, and how hard problems bite: with bite 4, a quarter of tracks having
 * the problem already scores zero. Things that stop a gig (missing files,
 * unanalysed tracks) weigh and bite the most.
 */
const RULES: Record<HealthPartId, { label: string; weight: number; bite: number }> = {
  files: { label: 'Files found', weight: 20, bite: 5 },
  analysed: { label: 'Analysed', weight: 15, bite: 2 },
  duplicates: { label: 'No duplicates', weight: 12, bite: 4 },
  cues: { label: 'Cues on tracks you play', weight: 12, bite: 1 },
  keys: { label: 'Keys', weight: 10, bite: 1.5 },
  bpm: { label: 'BPM looks right', weight: 8, bite: 5 },
  genres: { label: 'Genres', weight: 8, bite: 1 },
  quality: { label: 'Audio quality', weight: 6, bite: 2 },
  organised: { label: 'In a playlist', weight: 5, bite: 1 },
  spelling: { label: 'Tidy genre names', weight: 4, bite: 5 },
};

export function gradeOf(score: number): HealthGrade {
  if (score >= 95) return 'Festival ready';
  if (score >= 85) return 'Club ready';
  if (score >= 70) return 'Getting there';
  if (score >= 50) return 'Needs work';
  return 'Rescue mission';
}

type Scored = Pick<HealthPart, 'id' | 'score'>;

/** Weighted average of the parts. Parts that couldn't be checked are left out rather than counted as zero. */
export function totalScore(parts: readonly Scored[]): number {
  const weight = parts.reduce((a, p) => a + RULES[p.id].weight, 0);
  if (!weight) return 0;
  const total = parts.reduce((a, p) => a + p.score * RULES[p.id].weight, 0) / weight;
  // 100 is only for a library with nothing left to fix.
  return parts.every((p) => p.score === 100) ? 100 : Math.min(99, Math.round(total));
}

export function healthScore(input: HealthInput): HealthScore {
  const real = input.tracks.filter((t) => !t.isSample);
  const n = real.length;
  if (!n) return { score: 0, grade: gradeOf(0), tracks: 0, parts: [], notes: ['There are no tracks in this library yet.'] };
  const notes: string[] = [];
  const cleanup = new Map(cleanupSuggestions(real).map((c) => [c.kind, c.count]));
  const spare = findDuplicates(real, { playlistCount: input.playlistCount, cueCount: input.cueCount })
    .filter((d) => d.kind === 'exact')
    .reduce((a, d) => a + d.tracks.length - 1, 0);
  const playing = real.filter((t) => t.playCount > 0 || input.played.has(t.id));
  const local = real.filter((t) => t.source !== 'streaming').length;
  const genres = new Set(real.map((t) => t.genre).filter(Boolean)).size;
  const s = (k: number, one = 'track', many = 'tracks') => `${k.toLocaleString('en-US')} ${k === 1 ? one : many}`;

  const parts: HealthPart[] = [];
  const add = (id: HealthPartId, problems: number, outOf: number, fix: string): void => {
    if (!outOf) return;
    const { label, weight, bite } = RULES[id];
    // Floor, so one bad track in 30,000 still shows as not quite perfect.
    const score = Math.max(0, Math.floor(100 * (1 - (problems / outOf) * bite)));
    parts.push({ id, label, score, weight, problems, gain: 0, fix: problems ? fix : null });
  };

  if (input.missingFiles === null) notes.push('Audio files were not checked, so missing files are not part of this score.');
  else if (local && input.missingFiles / local > 0.5) notes.push('Most audio files could not be found, which usually means the drive with your music is not plugged in. Missing files were left out of this score.');
  else add('files', input.missingFiles, local, `${s(input.missingFiles)} can't be found. Relocate them in Rekordbox (File → Display All Missing Files).`);
  const unanalysed = real.filter((t) => !t.analysed).length;
  add('analysed', unanalysed, n, `${s(unanalysed)} not analysed. Select them in Rekordbox and choose Analyze Track.`);
  add('duplicates', spare, n, `${s(spare, 'spare copy', 'spare copies')}. Ask me to merge your duplicates (cues, playlists and history are kept).`);
  const noCues = playing.filter((t) => !input.cueCount(t.id)).length;
  add('cues', noCues, playing.length, `${s(noCues)} you play ${noCues === 1 ? 'has' : 'have'} no cues. Ask me to help set cues, starting with your most played.`);
  const noKey = real.filter((t) => !t.camelot).length;
  add('keys', noKey, n, `${s(noKey)} without a key. Analyse with KEY ticked in Rekordbox.`);
  const octave = cleanup.get('bpm-octave') ?? 0;
  add('bpm', octave, n, `${s(octave)} probably at half or double tempo. Fix the beat grid in Rekordbox (×2 or ÷2).`);
  const noGenre = real.filter((t) => !t.genre).length;
  add('genres', noGenre, n, `${s(noGenre)} without a genre. Ask me to suggest genres.`);
  const low = cleanup.get('low-bitrate') ?? 0;
  add('quality', low, n, `${s(low)} under 256 kbps. Replace the ones you play out.`);
  const loose = real.filter((t) => !input.playlistCount(t.id)).length;
  add('organised', loose, n, `${s(loose)} in no playlist. Ask me for smart crates to sort them.`);
  add('spelling', cleanup.get('genre-spelling') ?? 0, genres, `${s(cleanup.get('genre-spelling') ?? 0, 'genre', 'genres')} spelled more than one way. Ask me to fix genre spelling.`);

  const weight = parts.reduce((a, p) => a + p.weight, 0);
  for (const p of parts) p.gain = Math.round(((100 - p.score) * p.weight * 10) / weight) / 10;
  const score = totalScore(parts);
  return { score, grade: gradeOf(score), tracks: n, parts, notes };
}

/** Gathers what the score needs from a library. */
export async function libraryHealthScore(lib: RekordboxLibrary, opts: { checkFiles?: boolean } = {}): Promise<HealthScore> {
  const tracks = lib.allTracks();
  // One pass over the playlists: asking per track is slow with hundreds of playlists.
  const inPlaylists = new Map<string, number>();
  for (const p of lib.playlistList()) {
    if (p.kind === 'folder') continue;
    for (const id of new Set(lib.playlistTracks(p.id).map((t) => t.id))) inPlaylists.set(id, (inPlaylists.get(id) ?? 0) + 1);
  }
  const played = new Set(lib.histories().flatMap((h) => lib.historyTracks(h.id).map((t) => t.id)));
  const missing = opts.checkFiles === false ? null : ((await lib.health({ checkFiles: true, limit: tracks.length + 1 })).missingFiles?.length ?? null);
  return healthScore({
    tracks,
    playlistCount: (id) => inPlaylists.get(id) ?? 0,
    cueCount: (id) => lib.cues(id).length,
    played,
    missingFiles: missing,
  });
}

// ------------------------------------------------------------------ remembering scores

export interface HealthRecord {
  /** ISO time */
  at: string;
  tracks: number;
  parts: Scored[];
}

export interface HealthComparison {
  /** Earlier check it is compared with */
  since: string;
  before: number;
  after: number;
  /** Parts both checks have, so the two numbers measure the same things */
  parts: Array<{ id: HealthPartId; label: string; before: number; after: number }>;
}

const FILE = 'health-scores.json';
const KEEP = 200;

export class HealthLog {
  constructor(
    private readonly dir: string,
    /** The library file; each library has its own list */
    dbPath: string,
  ) {
    this.key = createHash('sha256').update(dbPath).digest('hex').slice(0, 16);
  }

  private readonly key: string;

  private async readAll(): Promise<Record<string, HealthRecord[]>> {
    try {
      const raw = JSON.parse(await fsp.readFile(join(this.dir, FILE), 'utf8')) as unknown;
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, HealthRecord[]>) : {};
    } catch {
      return {};
    }
  }

  /** Oldest first. */
  async list(): Promise<HealthRecord[]> {
    const l = (await this.readAll())[this.key];
    return Array.isArray(l) ? l.filter((x) => typeof x?.at === 'string' && Array.isArray(x.parts) && x.parts.every((p) => p?.id in RULES && typeof p.score === 'number')) : [];
  }

  /** Remembers a score, unless nothing changed since the last one. */
  async add(h: HealthScore, at = new Date().toISOString()): Promise<void> {
    if (!h.parts.length) return;
    const all = await this.readAll();
    const mine = await this.list();
    const parts = h.parts.map(({ id, score }) => ({ id, score }));
    const last = mine[mine.length - 1];
    if (last && JSON.stringify(last.parts) === JSON.stringify(parts)) return;
    mine.push({ at, tracks: h.tracks, parts });
    // Past the cap, drop from the middle: the very first score is the best "before".
    if (mine.length > KEEP) mine.splice(1, mine.length - KEEP);
    all[this.key] = mine;
    await writeAtomic(join(this.dir, FILE), JSON.stringify(all));
  }
}

/** Picks the check to compare with: the first ever, the previous one, or the last one on or before a date. */
export function pickBaseline(records: readonly HealthRecord[], since = 'first'): HealthRecord | null {
  if (!records.length) return null;
  if (since === 'first') return records[0]!;
  if (since === 'last') return records[records.length - 1]!;
  return [...records].reverse().find((x) => x.at.slice(0, 10) <= since) ?? records[0]!;
}

export function compareHealth(before: HealthRecord, now: HealthScore): HealthComparison | null {
  const old = new Map(before.parts.map((p) => [p.id, p.score]));
  const parts = now.parts.filter((p) => old.has(p.id)).map((p) => ({ id: p.id, label: p.label, before: old.get(p.id)!, after: p.score }));
  if (!parts.length || parts.every((p) => p.before === p.after)) return null;
  return {
    since: before.at,
    before: totalScore(parts.map((p) => ({ id: p.id, score: p.before }))),
    after: totalScore(parts.map((p) => ({ id: p.id, score: p.after }))),
    parts,
  };
}

// ------------------------------------------------------------------ the image

const PALETTE: CardPalette = { from: '#0c3b3a', to: '#071517', ink: '#ffffff', soft: '#9cc5bf', accent: '#5ff2b0' };

function tone(score: number): string {
  return score >= 85 ? '#5ff2b0' : score >= 70 ? '#ffe14d' : score >= 50 ? '#ffb057' : '#ff7a6b';
}

export function healthCard(h: HealthScore, cmp: HealthComparison | null, opts: { djName?: string; story?: boolean } = {}): ShareCard {
  const p = PALETTE;
  const rows = (cmp?.parts ?? h.parts.map((x) => ({ ...x, before: null as number | null, after: x.score }))).slice(0, 10);
  const now = cmp?.after ?? h.score;
  const head = cmp
    ? [
        text(80, 486, String(cmp.before), { size: 210, weight: 800, fill: tone(cmp.before), opacity: 0.55 }),
        text(80, 550, 'before', { size: 36, weight: 600, fill: p.soft }),
        `<path d="M470,418 h110 m-38,-38 l38,38 l-38,38" fill="none" stroke="${p.soft}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>`,
        text(1000, 486, String(cmp.after), { size: 290, weight: 900, fill: tone(cmp.after), anchor: 'end', spacing: -6 }),
        text(1000, 550, 'now', { size: 36, weight: 600, fill: p.soft, anchor: 'end' }),
      ]
    : [text(72, 510, String(h.score), { size: 320, weight: 900, fill: tone(h.score), spacing: -8 }), text(1000, 510, 'out of 100', { size: 44, weight: 600, fill: p.soft, anchor: 'end' })];
  const step = 570 / Math.max(rows.length, 8);
  const body = [
    text(80, 128, opts.djName ?? 'My Rekordbox library', { size: 34, weight: 700, fill: p.soft, width: 920 }),
    text(80, 214, gradeOf(now), { size: 84, weight: 900, width: 920 }),
    ...head,
    ...rows.map((x, i) => {
      const y = 620 + i * step;
      return [
        text(80, y + 28, x.label, { size: 32, weight: 600, width: 400 }),
        rect(490, y + 6, 420, 24, '#ffffff', 12, 0.1),
        rect(490, y + 6, (x.after / 100) * 420, 24, tone(x.after), 12),
        x.before !== null ? rect(490 + (x.before / 100) * 420 - 3, y, 6, 36, '#ffffff', 3) : '',
        text(1000, y + 30, String(x.after), { size: 32, weight: 800, anchor: 'end' }),
      ].join('');
    }),
    cmp ? rect(80, 1205, 6, 30, '#ffffff', 3) + text(100, 1230, `where it was on ${cmp.since.slice(0, 10)}`, { size: 28, weight: 500, fill: p.soft }) : '',
  ].join('\n');
  return { id: 'library-health', title: 'Library health', svg: cardFrame('health', `Library health ${now} out of 100`, p, body, { story: opts.story, footer: `${h.tracks.toLocaleString('en-US')} tracks` }) };
}

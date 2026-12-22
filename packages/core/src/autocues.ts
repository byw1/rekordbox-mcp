/**
 * Cue suggestions from Rekordbox's own phrase analysis: the first downbeat,
 * the drops, the breakdown and the outro. Suggestions only; writing them goes
 * through LibraryEditor like every other cue edit.
 */
import type { AnlzData, Mood, Phrase } from './anlz.js';
import type { EditOp } from './edits.js';
import type { Cue, RekordboxLibrary, Track } from './library.js';

export interface CueIdea {
  name: 'Intro' | 'Drop' | 'Breakdown' | 'Drop 2' | 'Outro' | 'Chorus' | 'Chorus 2' | 'Bridge';
  timeMs: number;
  /** Bar number on the beat grid, counted from the first downbeat */
  bar: number;
  why: string;
}

interface Section {
  label: string;
  startBeat: number;
  endBeat: number;
}

/** Joins neighbouring phrases of the same kind ("Up", "Up" → one section). */
function sections(phrases: Phrase[]): Section[] {
  const out: Section[] = [];
  for (const p of phrases) {
    const label = p.label.replace(/\s+\d+$/, '');
    const last = out[out.length - 1];
    if (last && last.label === label) last.endBeat = p.endBeat;
    else out.push({ label, startBeat: p.startBeat, endBeat: p.endBeat });
  }
  return out;
}

/** Finds the moments worth a cue. Empty when the track has no phrase analysis or no beat grid. */
export function cueIdeas(a: Pick<AnlzData, 'beats' | 'phrases'> & { mood: Mood | null }): CueIdea[] {
  const { beats } = a;
  if (!beats.length || !a.phrases.length) return [];
  const secs = sections(a.phrases);
  const firstDown = Math.max(0, beats.findIndex((b) => b.beat === 1));
  const out: CueIdea[] = [];
  const add = (name: CueIdea['name'], beatNumber: number, why: string): void => {
    const i = Math.max(firstDown, beatNumber - 1);
    const b = beats[i];
    if (!b || out.some((c) => c.timeMs === b.timeMs)) return;
    out.push({ name, timeMs: b.timeMs, bar: Math.floor((i - firstDown) / 4) + 1, why });
  };
  // Rekordbox calls the main section "Chorus"; in club tracks (high mood) that's the drop.
  const club = a.mood === 'high';
  add('Intro', firstDown + 1, 'first downbeat');
  const mains = secs.filter((s) => s.label === 'Chorus');
  const first = mains[0];
  if (first) add(club ? 'Drop' : 'Chorus', first.startBeat, club ? 'the first main section starts' : 'the first chorus starts');
  const down = secs.find((s) => (s.label === 'Down' || s.label === 'Bridge') && (!first || s.startBeat > first.startBeat));
  if (down) add(club ? 'Breakdown' : 'Bridge', down.startBeat, club ? 'the energy drops after the first drop' : 'the bridge starts');
  // A second main section only counts once the track has gone somewhere else first.
  const second = mains.find((s) => first && s.startBeat > first.endBeat && (!down || s.startBeat > down.startBeat));
  if (second) add(club ? 'Drop 2' : 'Chorus 2', second.startBeat, 'it comes back after the break');
  const outro = secs[secs.length - 1];
  if (outro?.label === 'Outro') add('Outro', outro.startBeat, 'where to start mixing out');
  return out.sort((x, y) => x.timeMs - y.timeMs);
}

export interface CueSuggestion {
  track: Track;
  cues: Array<CueIdea & { slot: string }>;
}

export type CueSkip = 'has-cues' | 'no-phrases' | 'nothing-new';

export interface SuggestCuesOptions {
  /** hot = hot cues in free slots, memory = memory cues, both = one of each (default hot) */
  as?: 'hot' | 'memory' | 'both';
  /** Also add to tracks that already have hot cues, using only free slots (default false: those are left alone) */
  addToExisting?: boolean;
  /** Only these moments */
  only?: string[];
}

const SLOTS = 'ABCDEFGH'.split('');

/** Fits ideas around the cues a track already has; existing cues are never replaced. */
export function placeCues(ideas: CueIdea[], existing: Cue[], opts: SuggestCuesOptions = {}): Array<CueIdea & { slot: string }> {
  const as = opts.as ?? 'hot';
  const only = opts.only?.length ? opts.only.map((x) => x.toLowerCase()) : null;
  const pick = only ? ideas.filter((i) => only.some((o) => i.name.toLowerCase().startsWith(o))) : ideas;
  const near = (kind: Cue['kind'], ms: number): boolean => existing.some((c) => c.kind === kind && Math.abs(c.timeMs - ms) <= 60);
  const free = SLOTS.filter((s) => !existing.some((c) => c.kind === 'hot' && c.slot === s));
  const out: Array<CueIdea & { slot: string }> = [];
  for (const i of pick) {
    if (as !== 'memory' && !near('hot', i.timeMs) && free.length) out.push({ ...i, slot: free.shift()! });
    if (as !== 'hot' && !near('memory', i.timeMs)) out.push({ ...i, slot: 'memory' });
  }
  return out;
}

/** Suggests cues for many tracks and the changes that would add them. */
export async function suggestCues(lib: RekordboxLibrary, tracks: Track[], opts: SuggestCuesOptions = {}): Promise<{ suggestions: CueSuggestion[]; skipped: Array<{ track: Track; reason: CueSkip }>; ops: EditOp[] }> {
  const suggestions: CueSuggestion[] = [];
  const skipped: Array<{ track: Track; reason: CueSkip }> = [];
  const kind = opts.as === 'memory' ? 'memory' : 'hot';
  for (let i = 0; i < tracks.length; i += 24) {
    const batch = tracks.slice(i, i + 24);
    const data = await Promise.all(batch.map((t) => lib.analysis(t.id).catch(() => null)));
    batch.forEach((track, j) => {
      const existing = lib.cues(track.id);
      if (!opts.addToExisting && existing.some((c) => c.kind === kind)) return void skipped.push({ track, reason: 'has-cues' });
      // The grid can run past the end of the file; a cue there could not be saved.
      const ideas = data[j] ? cueIdeas(data[j]!).filter((c) => !track.durationSec || c.timeMs < track.durationSec * 1000) : [];
      if (!ideas.length) return void skipped.push({ track, reason: 'no-phrases' });
      const cues = placeCues(ideas, existing, opts);
      if (!cues.length) return void skipped.push({ track, reason: 'nothing-new' });
      suggestions.push({ track, cues });
    });
  }
  const ops: EditOp[] = suggestions.flatMap((s) => s.cues.map((c) => ({ op: 'setCue' as const, trackId: s.track.id, slot: c.slot, timeMs: c.timeMs, comment: c.name })));
  return { suggestions, skipped, ops };
}

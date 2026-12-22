/**
 * The common shape every DJ app's library is read into, and how such a
 * library becomes Rekordbox changes: playlists in a new folder, cues for
 * tracks that have none, ratings where there are none.
 */
import type { EditOp } from '../edits.js';
import { similarity, TrackMatcher, splitArtists } from '../importer.js';
import type { Cue, RekordboxLibrary, Track } from '../library.js';
import { pathToLocation, xmlEscape } from '../rbxml.js';

export type DjApp = 'serato' | 'traktor' | 'engine';
export const APP_NAMES: Record<DjApp, string> = { serato: 'Serato', traktor: 'Traktor', engine: 'Engine DJ' };

export interface ForeignCue {
  /** Pad number 0–7, or null for a cue without a pad */
  pad: number | null;
  timeMs: number;
  loopEndMs: number | null;
  name: string;
}

export interface ForeignTrack {
  /** Key used by the playlists (the app's own id or path) */
  key: string;
  path: string;
  title: string;
  artist: string;
  album?: string;
  genre?: string;
  comment?: string;
  label?: string;
  year?: number | null;
  /** 0–5 stars */
  rating: number;
  bpm: number;
  musicalKey?: string;
  durationSec: number;
  cues: ForeignCue[];
}

export interface ForeignPlaylist {
  name: string;
  children: ForeignPlaylist[];
  /** Track keys in order; null for a folder */
  tracks: string[] | null;
}

export interface ForeignLibrary {
  app: DjApp;
  source: string;
  tracks: ForeignTrack[];
  playlists: ForeignPlaylist[];
  notes: string[];
  /** For apps that keep cues in the audio files: reads one track's cues when they're needed */
  loadCues?: (t: ForeignTrack) => Promise<ForeignCue[]>;
}

/** A track's cues, wherever its app keeps them. */
export async function cuesOf(src: ForeignLibrary, t: ForeignTrack): Promise<ForeignCue[]> {
  return t.cues.length || !src.loadCues ? t.cues : src.loadCues(t);
}

export class ConvertError extends Error {}

const slash = (p: string): string => p.replace(/\\/g, '/').normalize('NFC');

/** Puts loops with no pad of their own on free pads, as other apps keep loops on separate buttons. */
export function mergeLoops(cues: ForeignCue[], loops: ForeignCue[]): ForeignCue[] {
  const out = [...cues];
  const used = new Set(cues.map((c) => c.pad));
  for (const l of loops) {
    let pad: number | null = null;
    for (let i = 0; i < 8 && pad === null; i++) if (!used.has(i)) pad = i;
    if (pad !== null) used.add(pad);
    out.push({ ...l, pad });
  }
  return out;
}

export interface ForeignMatch {
  source: ForeignTrack;
  track: Track | null;
  by: 'path' | 'file' | 'name' | null;
}

/** Finds each foreign track in the Rekordbox library: same file, same file name and length, then artist and title. */
export function matchForeign(lib: RekordboxLibrary, tracks: ForeignTrack[]): Map<string, ForeignMatch> {
  const real = lib.allTracks().filter((t) => !t.isSample);
  const byPath = new Map<string, Track>();
  const byFile = new Map<string, Track[]>();
  for (const t of real) {
    const p = slash(t.path).toLowerCase();
    if (!p) continue;
    byPath.set(p, t);
    const f = p.split('/').pop()!;
    (byFile.get(f) ?? byFile.set(f, []).get(f)!).push(t);
  }
  let matcher: TrackMatcher | null = null;
  const out = new Map<string, ForeignMatch>();
  const closeLength = (a: number, b: number): boolean => !a || !b || Math.abs(a - b) <= 3;
  for (const s of tracks) {
    const p = slash(s.path).toLowerCase();
    let track: Track | null = byPath.get(p) ?? null;
    let by: ForeignMatch['by'] = track ? 'path' : null;
    if (!track && p) {
      const hits = (byFile.get(p.split('/').pop()!) ?? []).filter((t) => closeLength(s.durationSec, t.durationSec) && (!s.title || !t.title || similarity(s.title.toLowerCase(), t.title.toLowerCase()) >= 0.6));
      if (hits.length === 1) [track, by] = [hits[0]!, 'file'];
    }
    if (!track && s.title && s.artist) {
      matcher ??= new TrackMatcher(real);
      const best = matcher.candidates({ title: s.title, artists: splitArtists(s.artist), durationSec: s.durationSec || undefined, bpm: s.bpm || undefined }, 1)[0];
      // Cues only fit the same recording, so the length has to agree too.
      if (best && best.score >= 0.9 && closeLength(s.durationSec, best.track.durationSec)) [track, by] = [best.track, 'name'];
    }
    out.set(s.key, { source: s, track, by });
  }
  return out;
}

export interface ConvertImportOptions {
  folderName?: string;
  /** Only playlists/folders with these names */
  only?: string[];
  /** Bring cues over for tracks without cues of their own (default true) */
  cues?: boolean;
  /** Bring ratings over where Rekordbox has none (default true) */
  ratings?: boolean;
  /** Tracks whose cues are written in one go (default 400) */
  maxCueTracks?: number;
}

export interface ConvertImportPlan {
  ops: EditOp[];
  playlists: number;
  matched: number;
  notInLibrary: ForeignTrack[];
  cueTracks: number;
  /** Tracks not looked at because this batch is full: import again after applying to continue */
  cueTracksLeft: number;
  /** Tracks left alone because they already have cues in Rekordbox */
  hadCues: number;
  shiftedCues: number;
  ratings: number;
}

const SLOTS = 'ABCDEFGH';
/**
 * Apps disagree by up to ~26 ms about where an MP3 starts (encoder delay).
 * A cue that close to a Rekordbox beat was meant to be on it.
 */
const SNAP_MS = 35;

const nameKey = (s: string): string => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function pickPlaylists(list: ForeignPlaylist[], only?: string[]): ForeignPlaylist[] {
  if (!only?.length) return list;
  const want = new Set(only.map(nameKey));
  const walk = (nodes: ForeignPlaylist[]): ForeignPlaylist[] => nodes.flatMap((n) => (want.has(nameKey(n.name)) ? [n] : walk(n.children)));
  return walk(list);
}

const playlistKeys = (list: ForeignPlaylist[]): Set<string> => {
  const out = new Set<string>();
  const walk = (n: ForeignPlaylist): void => {
    for (const k of n.tracks ?? []) out.add(k);
    n.children.forEach(walk);
  };
  list.forEach(walk);
  return out;
};

/** Works out the library changes that bring a foreign library into Rekordbox. Nothing that exists is replaced. */
export async function planConvertImport(lib: RekordboxLibrary, src: ForeignLibrary, opts: ConvertImportOptions = {}): Promise<ConvertImportPlan> {
  const chosen = pickPlaylists(src.playlists, opts.only);
  if (opts.only?.length && !chosen.length) throw new ConvertError(`No playlists called ${opts.only.map((o) => `"${o}"`).join(', ')} in ${APP_NAMES[src.app]}.`);
  const keys = opts.only?.length ? playlistKeys(chosen) : null;
  const tracks = keys ? src.tracks.filter((t) => keys.has(t.key)) : src.tracks;
  const matches = matchForeign(lib, tracks);
  const plan: ConvertImportPlan = { ops: [], playlists: 0, matched: 0, notInLibrary: [], cueTracks: 0, cueTracksLeft: 0, hadCues: 0, shiftedCues: 0, ratings: 0 };

  if (chosen.length) {
    let n = 0;
    const root = 'convert-root';
    plan.ops.push({ op: 'createPlaylist', name: opts.folderName ?? `From ${APP_NAMES[src.app]} ${new Date().toISOString().slice(0, 10)}`, folder: true, ref: root });
    const visit = (p: ForeignPlaylist, parent: string): void => {
      const ids = [...new Set((p.tracks ?? []).map((k) => matches.get(k)?.track?.id).filter((x): x is string => !!x))];
      let into = parent;
      if (p.children.length || p.tracks === null) {
        into = `convert-${++n}`;
        plan.ops.push({ op: 'createPlaylist', name: p.name || 'Folder', folder: true, parent, ref: into });
      }
      // Serato crates can hold tracks and other crates at once; Rekordbox folders can't.
      if (p.tracks !== null && (ids.length || !p.children.length)) {
        plan.ops.push({ op: 'createPlaylist', name: p.name || 'Playlist', parent: into, ...(ids.length ? { trackIds: ids } : {}) });
        plan.playlists++;
      }
      for (const c of p.children) visit(c, into);
    };
    for (const p of chosen) visit(p, root);
  }

  const done = new Set<string>();
  for (const m of matches.values()) {
    if (!m.track) {
      plan.notInLibrary.push(m.source);
      continue;
    }
    plan.matched++;
    if (done.has(m.track.id)) continue;
    done.add(m.track.id);
    const { track, source } = m;
    if (opts.ratings !== false && source.rating && !track.rating) {
      plan.ops.push({ op: 'setRating', trackIds: [track.id], rating: source.rating });
      plan.ratings++;
    }
    if (opts.cues === false || (!source.cues.length && !src.loadCues)) continue;
    if (lib.cues(track.id).length) {
      plan.hadCues++;
      continue;
    }
    if (plan.cueTracks >= (opts.maxCueTracks ?? 400)) {
      plan.cueTracksLeft++;
      continue;
    }
    const cues = await cuesOf(src, source);
    if (!cues.length) continue;
    const beats = (await lib.analysis(track.id).catch(() => null))?.beats.map((b) => b.timeMs) ?? [];
    const end = track.durationSec ? track.durationSec * 1000 : Infinity;
    const used = new Set<string>();
    let any = false;
    for (const c of cues) {
      const at = snap(c.timeMs, beats);
      if (at < 0 || at >= end) continue;
      const letter = c.pad === null ? null : SLOTS[c.pad];
      const slot = letter && !used.has(letter) ? letter : 'memory';
      const id = slot === 'memory' ? `m${at}` : slot;
      if (used.has(id)) continue;
      used.add(id);
      const loopEnd = c.loopEndMs === null ? null : Math.min(snap(c.loopEndMs, beats), end);
      if (at !== Math.round(c.timeMs)) plan.shiftedCues++;
      plan.ops.push({ op: 'setCue', trackId: track.id, slot, timeMs: at, loopEndMs: loopEnd !== null && loopEnd > at ? loopEnd : null, comment: c.name.slice(0, 200) });
      any = true;
    }
    if (any) plan.cueTracks++;
  }
  return plan;
}

/** The nearest beat when it's within the encoder-delay distance, else the time itself. */
export function snap(ms: number, beats: number[]): number {
  let lo = 0;
  let hi = beats.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (beats[mid]! < ms) lo = mid + 1;
    else hi = mid;
  }
  const near = [beats[lo - 1], beats[lo]].filter((b): b is number => b !== undefined).sort((a, b) => Math.abs(a - ms) - Math.abs(b - ms))[0];
  return near !== undefined && Math.abs(near - ms) <= SNAP_MS ? near : Math.round(ms);
}

const RATING = [0, 51, 102, 153, 204, 255];

/**
 * Tracks that aren't in the Rekordbox library yet, as a Rekordbox XML file:
 * Rekordbox itself then adds them, with their cues and playlists, from its
 * "rekordbox xml" sidebar.
 */
export async function foreignToXml(src: ForeignLibrary, tracks: ForeignTrack[], only?: string[]): Promise<{ xml: string; tracks: number; playlists: number }> {
  const ids = new Map(tracks.map((t, i) => [t.key, i + 1]));
  const x = xmlEscape;
  let playlists = 0;
  const cues = new Map<string, ForeignCue[]>();
  for (const t of tracks) cues.set(t.key, await cuesOf(src, t));
  const trackXml = tracks.map((t) => {
    const attrs: Array<[string, unknown]> = [
      ['TrackID', ids.get(t.key)], ['Name', t.title], ['Artist', t.artist], ['Album', t.album ?? ''], ['Genre', t.genre ?? ''],
      ['TotalTime', Math.round(t.durationSec)], ['Year', t.year ?? ''], ['AverageBpm', t.bpm ? t.bpm.toFixed(2) : '0.00'],
      ['Comments', t.comment ?? ''], ['Rating', RATING[t.rating] ?? 0], ['Location', pathToLocation(t.path)], ['Tonality', t.musicalKey ?? ''], ['Label', t.label ?? ''],
    ];
    const marks = cues.get(t.key)!.map((c) => `      <POSITION_MARK Name="${x(c.name)}" Type="${c.loopEndMs ? 4 : 0}" Start="${(c.timeMs / 1000).toFixed(3)}"${c.loopEndMs ? ` End="${(c.loopEndMs / 1000).toFixed(3)}"` : ''} Num="${c.pad ?? -1}"/>`);
    const head = `    <TRACK ${attrs.map(([k, v]) => `${k}="${x(v)}"`).join(' ')}`;
    return marks.length ? `${head}>\n${marks.join('\n')}\n    </TRACK>` : `${head}/>`;
  });
  const node = (p: ForeignPlaylist): string[] => {
    const rows = [...new Set(p.tracks ?? [])].map((k) => ids.get(k)).filter((i): i is number => !!i);
    const kids = p.children.flatMap(node);
    const own = rows.length ? [`<NODE Name="${x(p.name)}" Type="1" KeyType="0" Entries="${rows.length}">${rows.map((i) => `<TRACK Key="${i}"/>`).join('')}</NODE>`] : [];
    playlists += own.length;
    return kids.length ? [`<NODE Type="0" Name="${x(p.name)}" Count="${kids.length + own.length}">\n${[...own, ...kids].join('\n')}\n</NODE>`] : own;
  };
  const top = pickPlaylists(src.playlists, only).flatMap(node);
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<DJ_PLAYLISTS Version="1.0.0">',
    '  <PRODUCT Name="Rekordbox Companion" Version="0.2.0" Company=""/>',
    `  <COLLECTION Entries="${tracks.length}">`,
    ...trackXml,
    '  </COLLECTION>',
    '  <PLAYLISTS>',
    `    <NODE Type="0" Name="ROOT" Count="${top.length}">`,
    ...top,
    '    </NODE>',
    '  </PLAYLISTS>',
    '</DJ_PLAYLISTS>',
    '',
  ].join('\n');
  return { xml, tracks: tracks.length, playlists };
}

/** Rekordbox cues as pads and plain cues, for writing into another app. */
export function toForeignCues(cues: Cue[]): ForeignCue[] {
  return cues.map((c) => ({ pad: c.kind === 'hot' && c.slot ? SLOTS.indexOf(c.slot) : null, timeMs: c.timeMs, loopEndMs: c.loopEndMs, name: c.comment }));
}

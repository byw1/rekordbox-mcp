/**
 * Missing-file rescue: finds audio files that moved or were renamed outside
 * Rekordbox, and works out which library track each one belongs to. It only
 * looks (names, sizes and folders); relinking goes through LibraryEditor.
 */
import { promises as fsp } from 'node:fs';
import { homedir, platform } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { EditOp } from './edits.js';
import type { RekordboxLibrary, Track } from './library.js';
import { similarity } from './importer.js';

export const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'mp4', 'aac', 'wav', 'aif', 'aiff', 'flac', 'alac', 'ogg']);

export type RescueConfidence =
  /** Same name and same size */
  | 'sure'
  /** Same name with a slightly different size (retagged), or same size and a similar name (renamed) */
  | 'likely'
  /** Only the name matches, or several different files fit: ask first */
  | 'maybe';

export interface RescueMatch {
  track: Track;
  from: string;
  to: string;
  confidence: RescueConfidence;
  why: string;
  /** Other files that could be it (best first) */
  others: string[];
}

export interface RescueReport {
  checked: number;
  missing: number;
  matches: RescueMatch[];
  /** The file was found, but another library track already uses it: merge the two instead */
  alreadyInLibrary: Array<{ track: Track; file: string; existing: Track }>;
  notFound: Track[];
  /** Missing tracks on drives that aren't plugged in right now */
  offlineDrives: Array<{ drive: string; tracks: number }>;
  searched: string[];
  filesSeen: number;
  /** The search stopped early (time or file limit), so "not found" may be wrong */
  stoppedEarly: boolean;
  /** Folder moves that explain many of the matches at once */
  moves: Array<{ from: string; to: string; tracks: number }>;
}

export interface RescueOptions {
  /** Folders to search. Default: music folders, where the library's other files live, and plugged-in drives */
  folders?: string[];
  /** Only these tracks */
  trackIds?: string[];
  maxFiles?: number;
  timeoutMs?: number;
  home?: string;
}

interface Found {
  path: string;
  size: number;
}

const slash = (p: string): string => p.replace(/\\/g, '/');
/** Compares names the way people see them: macOS and other tools store accents differently. */
const nameKey = (p: string): string => slash(p).split('/').pop()!.normalize('NFC').toLowerCase();
const extOf = (p: string): string => {
  const e = /\.([a-z0-9]+)$/i.exec(p)?.[1]?.toLowerCase() ?? '';
  return e === 'aif' ? 'aiff' : e;
};
const stemOf = (name: string): string => name.replace(/\.[a-z0-9]+$/i, '').replace(/[\s_\-.()[\]]+/g, ' ').trim();

/** The drive a path lives on when it isn't the system disk, e.g. "/Volumes/MUSIC" or "E:/". */
export function externalDrive(path: string): string | null {
  const p = slash(path);
  const m = /^(\/Volumes\/[^/]+|\/media\/[^/]+\/[^/]+|\/run\/media\/[^/]+\/[^/]+)\//.exec(p) ?? /^([D-Zd-z]:\/)/.exec(p);
  return m ? m[1]! : null;
}

async function exists(path: string): Promise<boolean> {
  return fsp.access(path).then(
    () => true,
    () => false,
  );
}

/** Library tracks whose audio file isn't where Rekordbox thinks it is. */
export async function findMissingTracks(lib: RekordboxLibrary, trackIds?: string[]): Promise<{ checked: number; missing: Track[]; present: Track[] }> {
  const only = trackIds?.length ? new Set(trackIds) : null;
  const local = lib.allTracks().filter((t) => !t.isSample && t.source !== 'streaming' && t.path && (!only || only.has(t.id)));
  const missing: Track[] = [];
  const present: Track[] = [];
  for (let i = 0; i < local.length; i += 64) {
    const batch = local.slice(i, i + 64);
    const there = await Promise.all(batch.map((t) => exists(t.path)));
    batch.forEach((t, j) => (there[j] ? present : missing).push(t));
  }
  return { checked: local.length, missing, present };
}

/** Folders worth searching when the DJ doesn't name any. */
async function defaultFolders(present: Track[], home: string): Promise<string[]> {
  const out = new Set<string>(['Music', 'Downloads', 'Desktop', 'Documents'].map((d) => join(home, d)));
  const homeParts = slash(home).split('/').length;
  for (const t of present) {
    const drive = externalDrive(t.path);
    if (drive) out.add(drive);
    else {
      // The folder just below home (or the top-level folder elsewhere) that holds this file.
      const parts = slash(dirname(t.path)).split('/');
      const inHome = slash(t.path).startsWith(`${slash(home)}/`);
      const top = parts.slice(0, inHome ? homeParts + 1 : 3).join('/');
      if (top && top !== slash(home) && top !== '/Users' && top !== '/home') out.add(top);
    }
  }
  if (platform() === 'darwin') {
    for (const v of await fsp.readdir('/Volumes', { withFileTypes: true }).catch(() => [])) if (v.isDirectory()) out.add(join('/Volumes', v.name));
  } else if (platform() === 'win32') {
    for (const c of 'DEFGHIJKLMNOPQRSTUVWXYZ') if (await exists(`${c}:\\`)) out.add(`${c}:\\`);
  }
  return [...out];
}

const SKIP_DIRS = /^(node_modules|Library|System|Windows|Program Files.*|AppData|ProgramData|\$RECYCLE\.BIN|System Volume Information|PIONEER|_Serato_|Engine Library)$/i;

/** Lists the audio files under some folders, breadth first, skipping hidden and system folders. */
export async function scanAudio(roots: string[], opts: { maxFiles?: number; timeoutMs?: number } = {}): Promise<{ files: string[]; stoppedEarly: boolean }> {
  const maxFiles = opts.maxFiles ?? 400_000;
  const deadline = Date.now() + (opts.timeoutMs ?? 40_000);
  const files: string[] = [];
  const seen = new Set<string>();
  let queue = roots.map((r) => resolve(r));
  while (queue.length) {
    const next: string[] = [];
    for (let i = 0; i < queue.length; i += 32) {
      if (files.length >= maxFiles || Date.now() > deadline) return { files, stoppedEarly: true };
      const lists = await Promise.all(
        queue.slice(i, i + 32).map(async (dir) => {
          if (seen.has(dir)) return [];
          seen.add(dir);
          return (await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])).map((e) => ({ dir, e }));
        }),
      );
      for (const { dir, e } of lists.flat()) {
        if (e.name.startsWith('.')) continue;
        // Links are not followed, so a loop can't trap the search.
        if (e.isDirectory()) {
          if (!SKIP_DIRS.test(e.name)) next.push(join(dir, e.name));
        } else if (e.isFile() && AUDIO_EXTENSIONS.has(extOf(e.name).toLowerCase())) files.push(join(dir, e.name));
      }
    }
    queue = next;
  }
  return { files, stoppedEarly: false };
}

/** How many trailing folders two paths share (a moved folder keeps its inner structure). */
function sharedTail(a: string, b: string): number {
  const x = slash(a).normalize('NFC').toLowerCase().split('/').reverse();
  const y = slash(b).normalize('NFC').toLowerCase().split('/').reverse();
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

/** The part of the path that changed, e.g. "/Volumes/OLD/Music" → "/Users/me/Music". */
function movedPrefix(from: string, to: string): { from: string; to: string } {
  const n = sharedTail(from, to);
  const cut = (p: string): string => slash(p).split('/').slice(0, -n || undefined).join('/') || '/';
  return { from: cut(from), to: cut(to) };
}

export async function findMovedFiles(lib: RekordboxLibrary, opts: RescueOptions = {}): Promise<RescueReport> {
  const { checked, missing, present } = await findMissingTracks(lib, opts.trackIds);
  const report: RescueReport = { checked, missing: missing.length, matches: [], alreadyInLibrary: [], notFound: [], offlineDrives: [], searched: [], filesSeen: 0, stoppedEarly: false, moves: [] };
  if (!missing.length) return report;

  const offline = new Map<string, number>();
  for (const t of missing) {
    const d = externalDrive(t.path);
    if (d) offline.set(d, (offline.get(d) ?? 0) + 1);
  }
  for (const [drive, tracks] of offline) if (!(await exists(drive))) report.offlineDrives.push({ drive, tracks });

  const wanted = opts.folders?.length ? opts.folders : await defaultFolders(present, opts.home ?? homedir());
  for (const f of wanted) if (await exists(f)) report.searched.push(f);
  const scan = await scanAudio(report.searched, opts);
  report.filesSeen = scan.files.length;
  report.stoppedEarly = scan.stoppedEarly;

  await lib.ready();
  const sizes = new Map<string, number>();
  for (const r of lib.query('SELECT ID, FileSize FROM djmdContent', [], { maxRows: 1_000_000 }).rows) sizes.set(String(r[0]), Number(r[1] ?? 0));

  const byName = new Map<string, string[]>();
  for (const f of scan.files) (byName.get(nameKey(f)) ?? byName.set(nameKey(f), []).get(nameKey(f))!).push(f);
  const stat = async (path: string): Promise<Found | null> => fsp.stat(path).then((s) => ({ path, size: s.size }), () => null);

  // Renamed files can only be recognised by size, so sizes are read only when a name search failed.
  let bySize: Map<number, string[]> | null = null;
  const sizeIndex = async (): Promise<Map<number, string[]>> => {
    if (bySize) return bySize;
    bySize = new Map();
    for (let i = 0; i < scan.files.length; i += 128) {
      for (const f of await Promise.all(scan.files.slice(i, i + 128).map(stat))) if (f) (bySize.get(f.size) ?? bySize.set(f.size, []).get(f.size)!).push(f.path);
    }
    return bySize;
  };

  const pathKey = (p: string): string => slash(p).normalize('NFC');
  const owner = new Map(present.map((t) => [pathKey(t.path), t]));
  const claimed = new Map<string, RescueMatch>();
  for (const t of missing) {
    const size = sizes.get(t.id) ?? 0;
    const ext = extOf(t.path);
    let found = (await Promise.all((byName.get(nameKey(t.path)) ?? []).map(stat))).filter((x): x is Found => !!x);
    let renamed = false;
    if (!found.length && size > 0) {
      const stem = stemOf(nameKey(t.path));
      const label = stemOf(`${t.artist} ${t.title}`.toLowerCase());
      const alike = (p: string): boolean => {
        const s = stemOf(nameKey(p));
        return similarity(s, stem) >= 0.5 || similarity(s, label) >= 0.5;
      };
      found = ((await sizeIndex()).get(size) ?? []).filter((p) => extOf(p) === ext && alike(p)).map((path) => ({ path, size }));
      renamed = true;
    }
    if (!found.length) {
      report.notFound.push(t);
      continue;
    }
    const taken = found.filter((f) => owner.has(pathKey(f.path)));
    const free = found.filter((f) => !owner.has(pathKey(f.path)));
    if (!free.length) {
      report.alreadyInLibrary.push({ track: t, file: taken[0]!.path, existing: owner.get(pathKey(taken[0]!.path))! });
      continue;
    }
    const rank = (f: Found): number => (size && f.size === size ? 100 : size && Math.abs(f.size - size) / size < 0.05 ? 50 : 0) + sharedTail(t.path, f.path);
    free.sort((a, b) => rank(b) - rank(a) || a.path.length - b.path.length);
    const best = free[0]!;
    const same = size > 0 && best.size === size;
    const near = size > 0 && Math.abs(best.size - size) / size < 0.05;
    const folders = sharedTail(t.path, best.path);
    // Several files with this name and nothing to tell them apart.
    const unclear = !same && free.length > 1 && rank(free[1]!) === rank(best);
    let confidence: RescueConfidence = 'maybe';
    let why = 'same file name, but the size is different';
    if (renamed) {
      // The new name must say artist and title; numbered files of equal size look alike.
      const named = similarity(stemOf(nameKey(best.path)), stemOf(`${t.artist} ${t.title}`.toLowerCase())) >= 0.7;
      confidence = named && free.length === 1 ? 'likely' : 'maybe';
      why = 'same size and a similar name (renamed)';
    } else if (same) [confidence, why] = ['sure', 'same name and size'];
    else if (!unclear && near) [confidence, why] = ['likely', 'same name, size changed a little (tags edited)'];
    else if (!unclear && folders >= 3) [confidence, why] = ['likely', 'same name in the same folders'];
    else if (!size && !unclear) why = 'same file name (Rekordbox has no size to compare)';
    else if (unclear) why = `${free.length} files have this name`;
    const m: RescueMatch = { track: t, from: t.path, to: best.path, confidence, why, others: free.slice(1, 4).map((f) => f.path) };
    // Two tracks can't share a file: the second goes to the DJ to decide.
    const rival = claimed.get(pathKey(best.path));
    if (rival) {
      m.confidence = 'maybe';
      m.why = `also fits "${rival.track.title}"`;
      if (rival.confidence !== 'sure') rival.confidence = 'maybe';
    } else claimed.set(pathKey(best.path), m);
    report.matches.push(m);
  }

  const moves = new Map<string, { from: string; to: string; tracks: number }>();
  for (const m of report.matches) {
    if (m.confidence === 'maybe') continue;
    const p = movedPrefix(m.from, m.to);
    const k = `${p.from}\n${p.to}`;
    const e = moves.get(k) ?? { ...p, tracks: 0 };
    e.tracks++;
    moves.set(k, e);
  }
  report.moves = [...moves.values()].filter((m) => m.tracks > 1).sort((a, b) => b.tracks - a.tracks).slice(0, 10);
  return report;
}

/** The library changes that relink the given matches. */
export function relinkOps(matches: Array<{ track: { id: string }; to: string }>): EditOp[] {
  return matches.map((m) => ({ op: 'relocateTrack' as const, trackId: m.track.id, path: m.to }));
}

/** Checks a file the DJ pointed at by hand before it is offered as a relink. */
export async function checkRelinkTarget(track: Track, path: string): Promise<string | null> {
  const s = await fsp.stat(path).catch(() => null);
  if (!s?.isFile()) return `There is no file at "${path}".`;
  if (extOf(path) !== extOf(track.path)) return `"${basename(path)}" is a different file type from the original (.${extOf(track.path)}), so the beat grid and cues would not line up.`;
  return null;
}

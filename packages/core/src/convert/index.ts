/** Conversion between Rekordbox and Serato, Traktor and Engine DJ. */
import { existsSync, readdirSync, statSync, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { PlaylistNode, RekordboxLibrary, Track } from '../library.js';
import { cleanUserPath } from '../locate.js';
import { exportRekordboxXml, gridToTempo, type XmlTempo } from '../rbxml.js';
import { mp3TagWithMarkers, parseId3 } from './audiotags.js';
import { readEngineLibrary } from './enginedj.js';
import { ConvertError, toForeignCues, type DjApp, type ForeignLibrary } from './model.js';
import { buildMarkers, planCrates, readSeratoLibrary, type CrateFile } from './serato.js';
import { buildTraktorNml, parseTraktorNml } from './traktor.js';

export * from './model.js';
export * from './serato.js';
export * from './traktor.js';
export * from './enginedj.js';
export { mp3TagWithMarkers, parseId3, readSeratoMarkers } from './audiotags.js';

export interface FoundLibrary {
  app: DjApp;
  /** What to pass back to read it */
  path: string;
  modified: string | null;
}

export interface FindOptions {
  home?: string;
  volumeRoots?: string[];
  os?: NodeJS.Platform;
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith('.'));
  } catch {
    return [];
  }
};

function drives(o: Required<FindOptions>): string[] {
  if (o.volumeRoots.length) return o.volumeRoots.flatMap((r) => list(r).map((n) => join(r, n)));
  if (o.os === 'darwin') return list('/Volumes').map((n) => join('/Volumes', n));
  if (o.os === 'win32') return [...'DEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `${c}:\\`);
  return ['/media', '/run/media'].flatMap((r) => list(r).flatMap((u) => list(join(r, u)).map((n) => join(r, u, n))));
}

/** Other DJ apps' libraries on this computer and its drives, newest first per app. */
export function findDjLibraries(opts: FindOptions = {}): FoundLibrary[] {
  const o = { home: opts.home ?? homedir(), volumeRoots: opts.volumeRoots ?? [], os: opts.os ?? process.platform };
  const out: FoundLibrary[] = [];
  const add = (app: DjApp, path: string, stamp = path): void => {
    if (!existsSync(stamp) || out.some((x) => x.path === path)) return;
    out.push({ app, path, modified: statSync(stamp).mtime.toISOString() });
  };
  const roots = [join(o.home, 'Music'), ...drives(o)];
  for (const r of roots) {
    const s = join(r, '_Serato_');
    if (existsSync(join(s, 'database V2')) || existsSync(join(s, 'Subcrates'))) add('serato', s, existsSync(join(s, 'database V2')) ? join(s, 'database V2') : s);
    add('engine', join(r, 'Engine Library', 'Database2', 'm.db'));
  }
  const ni = join(o.home, 'Documents', 'Native Instruments');
  for (const v of list(ni)) if (/^Traktor/i.test(v)) add('traktor', join(ni, v, 'collection.nml'));
  return out.sort((a, b) => a.app.localeCompare(b.app) || String(b.modified).localeCompare(String(a.modified)));
}

/** Opens another app's library, from a path the DJ gave or wherever it is found. */
export async function openDjLibrary(app: DjApp, path?: string | null, opts: FindOptions = {}): Promise<ForeignLibrary> {
  const found = findDjLibraries(opts).filter((f) => f.app === app);
  let p = path ? cleanUserPath(path) : '';
  if (!p && !found.length) {
    const where = { serato: 'Music/_Serato_ on this computer or on a drive', traktor: 'Documents/Native Instruments', engine: 'Music/Engine Library on this computer or on a drive' }[app];
    throw new ConvertError(`No ${{ serato: 'Serato', traktor: 'Traktor', engine: 'Engine DJ' }[app]} library found (looked in ${where}). If it is somewhere else, give its folder.`);
  }
  if (app === 'serato') {
    if (!p) return readSeratoLibrary(found.map((f) => f.path));
    if (basename(p) !== '_Serato_' && existsSync(join(p, '_Serato_'))) p = join(p, '_Serato_');
    return readSeratoLibrary([p]);
  }
  p ||= found[0]!.path;
  const file = app === 'traktor' ? ['collection.nml'] : ['m.db', join('Database2', 'm.db'), join('Engine Library', 'Database2', 'm.db')];
  if (existsSync(p) && statSync(p).isDirectory()) p = file.map((f) => join(p, f)).find((f) => existsSync(f)) ?? p;
  if (app === 'engine') return readEngineLibrary(p);
  const text = await fsp.readFile(p, 'utf8').catch(() => {
    throw new ConvertError(`Couldn't read "${path ?? p}".`);
  });
  return parseTraktorNml(text, p, opts.os);
}

// ------------------------------------------------------------------- export

export interface ConvertExportOptions {
  playlistIds?: string[];
  /** Folder for the files it makes */
  outDir: string;
  /** Serato: also copy the MP3s to outDir with their cues inside, and point the crates at the copies */
  seratoCopies?: boolean;
  home?: string;
}

export interface ConvertExportPlan {
  app: DjApp;
  tracks: Track[];
  playlists: number;
  files: Array<{ path: string; bytes: Buffer }>;
  copies: Array<{ track: Track; to: string }>;
  notes: string[];
  nextSteps: string;
}

function pick(lib: RekordboxLibrary, ids?: string[]): PlaylistNode[] {
  // Smart playlists travel as ordinary ones: other apps can't read Rekordbox's rules.
  if (!ids?.length) return lib.playlists();
  const want = new Set(ids);
  const walk = (nodes: PlaylistNode[]): PlaylistNode[] => nodes.flatMap((n) => (want.has(n.id) ? [n] : walk(n.children ?? [])));
  return walk(lib.playlists());
}

async function loadGrids(lib: RekordboxLibrary, tracks: Track[]): Promise<Map<string, XmlTempo[]>> {
  const out = new Map<string, XmlTempo[]>();
  for (let i = 0; i < tracks.length; i += 32) {
    const part = tracks.slice(i, i + 32);
    const data = await Promise.all(part.map((t) => lib.analysis(t.id).catch(() => null)));
    part.forEach((t, j) => data[j]?.beats.length && out.set(t.id, gridToTempo(data[j]!.beats)));
  }
  return out;
}

const safeName = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim(); // eslint-disable-line no-control-regex

/** Works out the files that carry playlists, cues and grids to another app. Writes nothing. */
export async function planConvertExport(lib: RekordboxLibrary, app: DjApp, opts: ConvertExportOptions): Promise<ConvertExportPlan> {
  const nodes = pick(lib, opts.playlistIds);
  const members = new Map<string, Track>();
  let playlists = 0;
  const visit = (n: PlaylistNode): void => {
    if (n.kind === 'folder') return (n.children ?? []).forEach(visit);
    playlists++;
    for (const t of lib.playlistTracks(n.id)) members.set(t.id, t);
  };
  nodes.forEach(visit);
  if (!opts.playlistIds?.length) for (const t of lib.allTracks()) if (!t.isSample) members.set(t.id, t);
  const local = [...members.values()].filter((t) => t.source !== 'streaming' && t.path);
  const notes: string[] = [];
  const streaming = members.size - local.length;
  if (streaming) notes.push(`${streaming} streaming track${streaming > 1 ? 's' : ''} left out: they only exist inside Rekordbox.`);
  const plan: ConvertExportPlan = { app, tracks: local, playlists, files: [], copies: [], notes, nextSteps: '' };
  const day = new Date().toISOString().slice(0, 10);
  const home = opts.home ?? homedir();

  if (app === 'engine') {
    const out = exportRekordboxXml(lib, { playlistIds: opts.playlistIds, grids: await loadGrids(lib, local) });
    plan.files.push({ path: join(opts.outDir, `rekordbox-for-engine-dj-${day}.xml`), bytes: Buffer.from(out.xml, 'utf8') });
    plan.playlists = out.playlists;
    notes.push('Smart playlists are not in this file.');
    plan.nextSteps = "Engine DJ Desktop reads this file itself: in its rekordbox source, choose this XML file, then right-click the rekordbox collection and pick Import Collection. Engine DJ asks whether to use hot cues or memory cues. Tracks already in Engine DJ don't pick up new cues.";
    return plan;
  }

  if (app === 'traktor') {
    const ids = new Set(local.map((t) => t.id));
    const view = new Proxy(lib, { get: (l, k) => (k === 'playlistTracks' ? (id: string) => l.playlistTracks(id).filter((t) => ids.has(t.id)) : Reflect.get(l, k, l)) });
    const { nml, memoryCuesAsPlain } = buildTraktorNml({ tracks: local, playlists: nodes, cues: (id) => lib.cues(id), grids: await loadGrids(lib, local), lib: view });
    plan.files.push({ path: join(opts.outDir, `rekordbox-for-traktor-${day}.nml`), bytes: Buffer.from(nml, 'utf8') });
    if (memoryCuesAsPlain) notes.push(`${memoryCuesAsPlain} memory cues go over as cue points without a pad.`);
    plan.nextSteps = "In Traktor, right-click Track Collection and choose Import Another Collection, then pick this file. Traktor keeps what it already has. Back up your Traktor collection first (Traktor's own Export the Collection does that).";
    return plan;
  }

  const files: CrateFile[] = [];
  const target = new Map<string, string>();
  if (opts.seratoCopies) {
    for (const t of local) {
      if (!/\.mp3$/i.test(t.path)) continue;
      const to = join(opts.outDir, `Serato music ${day}`, `${t.id} ${safeName(basename(t.path.replace(/\\/g, '/')))}`);
      target.set(t.id, to);
      plan.copies.push({ track: t, to });
    }
    const rest = local.length - plan.copies.length;
    if (rest) notes.push(`${rest} track${rest > 1 ? 's are' : ' is'} not MP3, so ${rest > 1 ? 'they go' : 'it goes'} into the crates without cues.`);
  } else {
    const cued = local.filter((t) => lib.cues(t.id).length).length;
    if (cued) notes.push(`Serato keeps cues inside the audio files, which this never changes, so the cues of ${cued} track${cued > 1 ? 's' : ''} stay behind. Copies with the cues inside can be made instead (MP3 only).`);
  }
  const usable = new Set(local.map((t) => t.id));
  files.push(...planCrates(nodes, (id) => lib.playlistTracks(id).filter((t) => usable.has(t.id)), `Rekordbox ${day}`, home, (t) => target.get(t.id) ?? t.path));
  if (!files.length) throw new ConvertError('Those playlists have no tracks that Serato can use.');
  for (const f of files) plan.files.push({ path: join(f.dir, 'Subcrates', f.file), bytes: f.bytes });
  plan.nextSteps = `Close Serato before writing. When it opens again, the playlists are under a crate called "Rekordbox ${day}". Serato analyses the tracks the first time.`;
  return plan;
}

/** Writes a planned export. New files only: nothing that exists is overwritten. */
export async function runConvertExport(lib: RekordboxLibrary, plan: ConvertExportPlan): Promise<{ files: string[]; copied: number; withoutCues: string[]; failed: string[] }> {
  const files: string[] = [];
  const withoutCues: string[] = [];
  const failed: string[] = [];
  let copied = 0;
  for (const c of plan.copies) {
    await fsp.mkdir(dirname(c.to), { recursive: true });
    try {
      if (!(await copyWithCues(c.track.path, c.to, buildMarkers(toForeignCues(lib.cues(c.track.id)))))) withoutCues.push(c.track.title);
      copied++;
    } catch {
      failed.push(c.track.title);
    }
  }
  for (const f of plan.files) {
    await fsp.mkdir(dirname(f.path), { recursive: true });
    const m = /^(.*?)(\.[a-z]+)$/i.exec(f.path)!;
    for (let i = 1; ; i++) {
      const path = i === 1 ? f.path : `${m[1]} (${i})${m[2]}`;
      try {
        await fsp.writeFile(path, f.bytes, { flag: 'wx' });
        files.push(path);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || i > 200) throw e;
      }
    }
  }
  return { files, copied, withoutCues, failed };
}

/** Copies an MP3 with Serato cues added to the copy. False when it had to be copied as it was. */
async function copyWithCues(from: string, to: string, markers: Buffer): Promise<boolean> {
  const src = await fsp.readFile(from);
  const made = mp3TagWithMarkers(src, markers);
  await fsp.writeFile(to, made ? Buffer.concat([made.tag, src.subarray(made.audioAt)]) : src);
  return !!made;
}

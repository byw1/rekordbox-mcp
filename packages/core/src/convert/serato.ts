/**
 * Serato libraries: the "_Serato_" folder (database V2 and crates) and the
 * cues Serato keeps inside each audio file. Writing adds new crate files only;
 * existing crates, the Serato database and the user's audio are never changed.
 * Formats as documented by https://github.com/Holzhaus/serato-tags.
 */
import { promises as fsp } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { PlaylistNode, Track } from '../library.js';
import { externalDrive } from '../rescue.js';
import { readSeratoMarkers } from './audiotags.js';
import { ConvertError, mergeLoops, type ForeignCue, type ForeignLibrary, type ForeignPlaylist, type ForeignTrack } from './model.js';

interface Field {
  tag: string;
  data: Buffer;
}

function fields(b: Buffer): Field[] {
  const out: Field[] = [];
  for (let o = 0; o + 8 <= b.length; ) {
    const len = b.readUInt32BE(o + 4);
    if (o + 8 + len > b.length) break;
    out.push({ tag: b.toString('latin1', o, o + 4), data: b.subarray(o + 8, o + 8 + len) });
    o += 8 + len;
  }
  return out;
}

const text = (b: Buffer): string => Buffer.from(b.subarray(0, b.length & ~1)).swap16().toString('utf16le').replace(/\0+$/, '');
const utf16 = (s: string): Buffer => Buffer.from(s, 'utf16le').swap16();
const field = (tag: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.write(tag, 0, 'latin1');
  head.writeUInt32BE(data.length, 4);
  return Buffer.concat([head, data]);
};

/** The disk a "_Serato_" folder describes; its paths are relative to that. */
export function seratoRoot(dir: string): string {
  const p = dir.replace(/\\/g, '/');
  const win = /^([A-Za-z]:)\//.exec(p);
  return win ? `${win[1]}/` : `${externalDrive(`${p}/`) ?? ''}/`;
}

const seconds = (s: string): number => {
  const m = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(s.trim());
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number.parseFloat(s) || 0;
};

export function parseSeratoDatabase(b: Buffer, root: string): ForeignTrack[] {
  const out: ForeignTrack[] = [];
  for (const f of fields(b)) {
    if (f.tag !== 'otrk') continue;
    const v = new Map(fields(f.data).map((x) => [x.tag, x.data]));
    const get = (tag: string): string => (v.has(tag) ? text(v.get(tag)!) : '');
    const rel = get('pfil').replace(/^\/+/, '');
    if (!rel) continue;
    const path = root + rel;
    out.push({
      key: path, path, title: get('tsng'), artist: get('tart'), album: get('talb'), genre: get('tgen'), comment: get('tcom'), label: get('tlbl'),
      year: Number(/\d{4}/.exec(get('ttyr'))?.[0]) || null, rating: 0, bpm: Number.parseFloat(get('tbpm')) || 0, musicalKey: get('tkey'), durationSec: seconds(get('tlen')), cues: [],
    });
  }
  return out;
}

/** Paths of the tracks in a crate, relative to the disk. */
export function parseCrate(b: Buffer): string[] {
  return fields(b)
    .filter((f) => f.tag === 'otrk')
    .map((f) => fields(f.data).find((x) => x.tag === 'ptrk'))
    .filter((x): x is Field => !!x)
    .map((x) => text(x.data).replace(/^\/+/, ''));
}

export function buildCrate(paths: string[]): Buffer {
  return Buffer.concat([field('vrsn', utf16('1.0/Serato ScratchLive Crate')), ...paths.map((p) => field('otrk', field('ptrk', utf16(p))))]);
}

const HEADER = Buffer.from([1, 1]);

/** Reads cues and loops out of "Serato Markers2" data. */
export function parseMarkers(data: Buffer): ForeignCue[] {
  if (data.length < 3 || data[0] !== 1 || data[1] !== 1) return [];
  const end = data.indexOf(0, 2);
  const b64 = data.toString('latin1', 2, end < 0 ? data.length : end).replace(/[^A-Za-z0-9+/]/g, '');
  // Serato sometimes writes one character too many or too few.
  const b = Buffer.from(b64.length % 4 === 1 ? `${b64}A` : b64, 'base64');
  const cues: ForeignCue[] = [];
  const loops: ForeignCue[] = [];
  for (let o = 2; o < b.length && b[o] !== 0; ) {
    const z = b.indexOf(0, o);
    if (z < 0 || z + 5 > b.length) break;
    const type = b.toString('latin1', o, z);
    const len = b.readUInt32BE(z + 1);
    const d = b.subarray(z + 5, z + 5 + len);
    o = z + 5 + len;
    const name = (at: number): string => {
      const e = d.indexOf(0, at);
      return d.toString('utf8', at, e < 0 ? d.length : e);
    };
    if (type === 'CUE' && d.length >= 12) cues.push({ pad: d[1]! < 8 ? d[1]! : null, timeMs: d.readUInt32BE(2), loopEndMs: null, name: name(12) });
    else if (type === 'LOOP' && d.length >= 20) {
      const start = d.readUInt32BE(2);
      const stop = d.readUInt32BE(6);
      if (stop > start && start !== 0xffffffff && stop !== 0xffffffff) loops.push({ pad: null, timeMs: start, loopEndMs: stop, name: name(20) });
    }
  }
  return mergeLoops(cues, loops);
}

const CUE_COLOURS = [0xcc0000, 0xcc8800, 0x0000cc, 0xcccc00, 0x00cc00, 0xcc00cc, 0x00cccc, 0x8800cc];

/** Builds "Serato Markers2" data: pads as cues, loops as saved loops. */
export function buildMarkers(cues: ForeignCue[]): Buffer {
  const entry = (type: string, d: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(d.length);
    return Buffer.concat([Buffer.from(`${type}\0`, 'latin1'), len, d]);
  };
  const label = (s: string): Buffer => {
    let t = s;
    while (Buffer.byteLength(t) > 50) t = [...t].slice(0, -1).join('');
    return Buffer.from(`${t.replace(/\0/g, '')}\0`, 'utf8');
  };
  const parts: Buffer[] = [HEADER, entry('COLOR', Buffer.from([0, 0xff, 0xff, 0xff]))];
  const points = cues.filter((c) => c.loopEndMs === null);
  const used = new Set(points.map((c) => c.pad));
  for (const c of points) {
    let pad = c.pad;
    // Serato has no memory cues: they take the pads that are left.
    for (let i = 0; i < 8 && pad === null; i++) if (!used.has(i)) pad = i;
    if (pad === null) continue;
    used.add(pad);
    const d = Buffer.alloc(12);
    d[1] = pad;
    d.writeUInt32BE(Math.round(c.timeMs), 2);
    d.writeUIntBE(CUE_COLOURS[pad]!, 7, 3);
    parts.push(entry('CUE', Buffer.concat([d, label(c.name)])));
  }
  cues.filter((c) => c.loopEndMs !== null).slice(0, 8).forEach((c, i) => {
    const d = Buffer.alloc(20);
    d[1] = i;
    d.writeUInt32BE(Math.round(c.timeMs), 2);
    d.writeUInt32BE(Math.round(c.loopEndMs!), 6);
    d.writeUInt32BE(0xffffffff, 10);
    d.writeUInt32BE(0x0027aae1, 14);
    parts.push(entry('LOOP', Buffer.concat([d, label(c.name)])));
  });
  parts.push(entry('BPMLOCK', Buffer.from([0])), Buffer.alloc(1));
  const b64 = Buffer.concat(parts).toString('base64').replace(/=/g, 'A').replace(/(.{72})(?=.)/g, '$1\n');
  const out = Buffer.concat([HEADER, Buffer.from(b64, 'latin1')]);
  // Always end with a zero byte: readers stop there.
  return Buffer.concat([out, Buffer.alloc(Math.max(1, 470 - out.length))]);
}

/** Reads one or more "_Serato_" folders (the computer's and those on drives) as one library. */
export async function readSeratoLibrary(dirs: string[]): Promise<ForeignLibrary> {
  const tracks = new Map<string, ForeignTrack>();
  const crates = new Map<string, { paths: string[] }>();
  let found = 0;
  for (const dir of dirs) {
    const root = seratoRoot(dir);
    const db = await fsp.readFile(join(dir, 'database V2')).catch(() => null);
    const names = (await fsp.readdir(join(dir, 'Subcrates')).catch(() => [] as string[])).filter((n) => /\.crate$/i.test(n) && !n.startsWith('.')).sort();
    if (!db && !names.length) continue;
    found++;
    for (const t of db ? parseSeratoDatabase(db, root) : []) tracks.set(t.key, t);
    for (const n of names) {
      const b = await fsp.readFile(join(dir, 'Subcrates', n)).catch(() => null);
      if (!b) continue;
      const paths = parseCrate(b).map((p) => root + p);
      for (const p of paths) {
        if (!tracks.has(p)) tracks.set(p, { key: p, path: p, title: basename(p).replace(/\.[a-z0-9]+$/i, ''), artist: '', rating: 0, bpm: 0, durationSec: 0, cues: [] });
      }
      // The same crate on two disks is one crate with tracks from both.
      const key = n.replace(/\.crate$/i, '');
      (crates.get(key) ?? crates.set(key, { paths: [] }).get(key)!).paths.push(...paths);
    }
  }
  if (!found) throw new ConvertError('No Serato library found there (looking for a "_Serato_" folder).');
  const top: ForeignPlaylist[] = [];
  for (const [name, { paths }] of [...crates].sort(([a], [b]) => a.localeCompare(b))) {
    let level = top;
    let node: ForeignPlaylist | undefined;
    for (const part of name.split('%%')) {
      node = level.find((x) => x.name === part);
      if (!node) level.push((node = { name: part, children: [], tracks: null }));
      level = node.children;
    }
    node!.tracks = paths;
  }
  return {
    app: 'serato', source: dirs.join(', '), tracks: [...tracks.values()], playlists: top, notes: [],
    loadCues: async (t) => {
      const m = await readSeratoMarkers(t.path);
      return m ? parseMarkers(m) : [];
    },
  };
}

export interface CrateFile {
  /** "_Serato_" folder it belongs in */
  dir: string;
  file: string;
  bytes: Buffer;
  tracks: number;
}

/** The "_Serato_" folder for a disk: on the drive itself, or in Music on the start-up disk. */
export function seratoDirFor(path: string, home: string): string {
  const drive = externalDrive(path);
  return drive ? join(drive, '_Serato_') : join(home, 'Music', '_Serato_');
}

const crateName = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/%%/g, '%').trim().slice(0, 80) || 'Playlist'; // eslint-disable-line no-control-regex

/** Turns playlists into crate files under one parent crate, split by disk the way Serato expects. */
export function planCrates(playlists: PlaylistNode[], tracksOf: (id: string) => Track[], parent: string, home: string, pathOf: (t: Track) => string = (t) => t.path): CrateFile[] {
  const out: CrateFile[] = [];
  const used = new Set<string>();
  const visit = (n: PlaylistNode, prefix: string): void => {
    const name = `${prefix}%%${crateName(n.name)}`;
    if (n.kind === 'folder') return void (n.children ?? []).forEach((c) => visit(c, name));
    const byDir = new Map<string, string[]>();
    for (const t of tracksOf(n.id)) {
      const path = pathOf(t).replace(/\\/g, '/');
      const dir = seratoDirFor(path, home);
      const rel = path.slice(seratoRoot(dirname(path)).length);
      (byDir.get(dir) ?? byDir.set(dir, []).get(dir)!).push(rel);
    }
    for (const [dir, paths] of byDir) {
      let file = `${name}.crate`;
      for (let i = 2; used.has(join(dir, file).toLowerCase()); i++) file = `${name} (${i}).crate`;
      used.add(join(dir, file).toLowerCase());
      out.push({ dir, file, bytes: buildCrate(paths), tracks: paths.length });
    }
  };
  for (const p of playlists) visit(p, crateName(parent));
  return out;
}

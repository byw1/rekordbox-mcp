/**
 * Reader for the device library that Rekordbox writes to USB sticks and SD
 * cards for CDJs/XDJs (PIONEER/rekordbox/export.pdb, "DeviceSQL").
 *
 * Format reference: Deep Symmetry, "Database Exports"
 * https://djl-analysis.deepsymmetry.org/rekordbox-export-analysis/exports.html
 * Read-only, dependency-free, tolerant of unknown tables and damaged pages.
 */
import { promises as fsp, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { camelotCode, parseKey, type CamelotKey } from './keys.js';

export interface DeviceTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  label: string;
  remixer: string;
  key: string;
  camelot: string | null;
  _key: CamelotKey | null;
  bpm: number;
  durationSec: number;
  rating: number;
  bitrate: number;
  sampleRate: number;
  fileSize: number;
  playCount: number;
  year: number | null;
  comment: string;
  dateAdded: string | null;
  /** Path on the device, from its root, e.g. /Contents/Artist/Album/file.mp3 */
  path: string;
  filename: string;
  /** Analysis file path on the device (/PIONEER/USBANLZ/…/ANLZ0000.DAT), empty if not analysed */
  anlzPath: string;
}

export interface DevicePlaylist {
  id: string;
  name: string;
  parentId: string;
  folder: boolean;
  sortOrder: number;
  trackIds: string[];
}

export interface DeviceLibraryData {
  tracks: DeviceTrack[];
  playlists: DevicePlaylist[];
}

const enum Table {
  Tracks = 0,
  Genres = 1,
  Artists = 2,
  Albums = 3,
  Labels = 4,
  Keys = 5,
  PlaylistTree = 7,
  PlaylistEntries = 8,
}

const PAGE_HEADER = 0x28;

/** Reads a DeviceSQL string at `at`. */
function dstr(buf: Buffer, at: number): string {
  if (at <= 0 || at >= buf.length) return '';
  const h = buf[at]!;
  if (h & 1) {
    const len = (h >> 1) - 1;
    return len > 0 && at + 1 + len <= buf.length ? buf.toString('latin1', at + 1, at + 1 + len) : '';
  }
  if (at + 4 > buf.length) return '';
  const len = buf.readUInt16LE(at + 1) - 4;
  if (len <= 0 || at + 4 + len > buf.length) return '';
  if (h === 0x40) return buf.toString('latin1', at + 4, at + 4 + len);
  if (h === 0x90) return buf.toString('utf16le', at + 4, at + 4 + len);
  return '';
}

/** Yields the heap offset of every present row in the table's data pages. */
function* rows(buf: Buffer, table: number): Generator<number> {
  if (buf.length < 28) return;
  const pageSize = buf.readUInt32LE(4);
  const numTables = buf.readUInt32LE(8);
  if (pageSize < 512 || pageSize > 65536 || numTables > 64) return;
  for (let t = 0; t < numTables; t++) {
    const p = 28 + t * 16;
    if (p + 16 > buf.length) return;
    if (buf.readUInt32LE(p) !== table) continue;
    let page = buf.readUInt32LE(p + 8);
    const last = buf.readUInt32LE(p + 12);
    const seen = new Set<number>();
    while (!seen.has(page) && (page + 1) * pageSize <= buf.length) {
      seen.add(page);
      const base = page * pageSize;
      const next = buf.readUInt32LE(base + 12);
      const flags = buf[base + 27]!;
      if ((flags & 0x40) === 0 && buf.readUInt32LE(base + 8) === table) {
        const small = buf[base + 24]!;
        const large = buf.readUInt16LE(base + 34);
        const n = large > small && large !== 0x1fff ? large : small;
        const groups = Math.ceil(n / 16);
        const end = base + pageSize;
        for (let g = 0; g < groups; g++) {
          const gEnd = end - g * 36;
          const present = buf.readUInt16LE(gEnd - 4);
          for (let i = 0; i < 16 && g * 16 + i < n; i++) {
            if (!(present & (1 << i))) continue;
            const ofs = buf.readUInt16LE(gEnd - 6 - i * 2);
            const at = base + PAGE_HEADER + ofs;
            if (at < end) yield at;
          }
        }
      }
      if (page === last) break;
      page = next;
    }
  }
}

function idNameTable(buf: Buffer, table: number, nameAt: number): Map<number, string> {
  const m = new Map<number, string>();
  for (const r of rows(buf, table)) m.set(buf.readUInt32LE(r), dstr(buf, r + nameAt));
  return m;
}

function nearFarName(buf: Buffer, r: number, nearAt: number): string {
  const subtype = buf.readUInt16LE(r);
  const ofs = subtype === 0x64 ? buf.readUInt16LE(r + nearAt + 1) : buf[r + nearAt]!;
  return dstr(buf, r + ofs);
}

/** Parses an export.pdb file. Unknown or damaged parts are skipped, never thrown. */
export function parseExportPdb(buf: Buffer): DeviceLibraryData {
  const genres = idNameTable(buf, Table.Genres, 4);
  const labels = idNameTable(buf, Table.Labels, 4);
  const keys = idNameTable(buf, Table.Keys, 8);
  const artists = new Map<number, string>();
  for (const r of rows(buf, Table.Artists)) artists.set(buf.readUInt32LE(r + 4), nearFarName(buf, r, 9));
  const albums = new Map<number, string>();
  for (const r of rows(buf, Table.Albums)) albums.set(buf.readUInt32LE(r + 12), nearFarName(buf, r, 21));

  const tracks: DeviceTrack[] = [];
  for (const r of rows(buf, Table.Tracks)) {
    if (r + 94 + 42 > buf.length) continue;
    const s = (i: number): string => dstr(buf, r + buf.readUInt16LE(r + 94 + i * 2));
    const keyName = keys.get(buf.readUInt32LE(r + 32)) ?? '';
    const k = parseKey(keyName);
    const year = buf.readUInt16LE(r + 80);
    tracks.push({
      id: String(buf.readUInt32LE(r + 72)),
      title: s(17),
      artist: artists.get(buf.readUInt32LE(r + 68)) ?? '',
      album: albums.get(buf.readUInt32LE(r + 64)) ?? '',
      genre: genres.get(buf.readUInt32LE(r + 60)) ?? '',
      label: labels.get(buf.readUInt32LE(r + 40)) ?? '',
      remixer: artists.get(buf.readUInt32LE(r + 44)) ?? '',
      key: keyName,
      camelot: camelotCode(k),
      _key: k,
      bpm: buf.readUInt32LE(r + 56) / 100,
      durationSec: buf.readUInt16LE(r + 84),
      rating: Math.min(5, buf[r + 89]!),
      bitrate: buf.readUInt32LE(r + 48),
      sampleRate: buf.readUInt32LE(r + 8),
      fileSize: buf.readUInt32LE(r + 16),
      playCount: buf.readUInt16LE(r + 78),
      year: year || null,
      comment: s(16),
      dateAdded: s(10) || null,
      path: s(20),
      filename: s(19),
      anlzPath: s(14),
    });
  }

  const entries = new Map<string, Array<{ i: number; t: string }>>();
  for (const r of rows(buf, Table.PlaylistEntries)) {
    const pl = String(buf.readUInt32LE(r + 8));
    (entries.get(pl) ?? entries.set(pl, []).get(pl)!).push({ i: buf.readUInt32LE(r), t: String(buf.readUInt32LE(r + 4)) });
  }
  const playlists: DevicePlaylist[] = [];
  for (const r of rows(buf, Table.PlaylistTree)) {
    const id = String(buf.readUInt32LE(r + 12));
    playlists.push({
      id,
      name: dstr(buf, r + 20),
      parentId: String(buf.readUInt32LE(r)),
      folder: buf.readUInt32LE(r + 16) !== 0,
      sortOrder: buf.readUInt32LE(r + 8),
      trackIds: (entries.get(id) ?? []).sort((a, b) => a.i - b.i).map((e) => e.t),
    });
  }
  playlists.sort((a, b) => a.sortOrder - b.sortOrder);
  return { tracks, playlists };
}

// ------------------------------------------------------------------ devices on disk

export interface DeviceLibrary extends DeviceLibraryData {
  /** Root of the drive (the folder that holds PIONEER/) */
  root: string;
  name: string;
  pdbPath: string;
  exportedAt: string | null;
}

/** Finds the PIONEER export under a drive root or any folder inside it. */
export function findDeviceExport(path: string): { root: string; pdbPath: string } | null {
  let dir = path.replace(/[\\/]+$/, '');
  for (let i = 0; i < 4 && dir; i++) {
    const pdb = join(dir, 'PIONEER', 'rekordbox', 'export.pdb');
    if (existsSync(pdb)) return { root: dir, pdbPath: pdb };
    const parent = join(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Drives that look like Rekordbox USB/SD exports (macOS /Volumes, Windows drive letters, Linux /media). */
export async function listDeviceExports(): Promise<Array<{ root: string; name: string }>> {
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    for (const c of 'DEFGHIJKLMNOPQRSTUVWXYZ') candidates.push(`${c}:\\`);
  } else {
    for (const base of ['/Volumes', '/media', `/media/${process.env.USER ?? ''}`, '/run/media']) {
      const list = await fsp.readdir(base).catch(() => [] as string[]);
      candidates.push(...list.map((n) => join(base, n)));
    }
  }
  return candidates
    .filter((c) => {
      try {
        return existsSync(join(c, 'PIONEER', 'rekordbox', 'export.pdb'));
      } catch {
        return false;
      }
    })
    .map((root) => ({ root, name: root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || root }));
}

export async function openDeviceLibrary(path: string): Promise<DeviceLibrary | null> {
  const hit = findDeviceExport(path);
  if (!hit) return null;
  const buf = await fsp.readFile(hit.pdbPath);
  let exportedAt: string | null = null;
  try {
    exportedAt = statSync(hit.pdbPath).mtime.toISOString();
  } catch {
    /* ignore */
  }
  return { ...parseExportPdb(buf), root: hit.root, name: hit.root.split(/[\\/]/).pop() || hit.root, pdbPath: hit.pdbPath, exportedAt };
}

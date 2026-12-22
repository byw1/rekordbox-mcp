/**
 * Reads an Engine DJ library (Engine Library/Database2/m.db, schemas 2 and 3).
 * Read-only, from an in-memory copy. Going the other way needs no database
 * writing: Engine DJ Desktop imports Rekordbox XML itself.
 *
 * Blob layouts as documented by libdjinterop: quick cues and track data are
 * zlib-compressed behind a big-endian length; loops are plain little-endian.
 */
import { promises as fsp } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { MemoryDatabase } from '../sqlite.js';
import { ConvertError, mergeLoops, type ForeignCue, type ForeignLibrary, type ForeignPlaylist, type ForeignTrack } from './model.js';

const MAX_BLOB = 1 << 20;

function unpack(blob: unknown): Buffer | null {
  if (!(blob instanceof Uint8Array) || blob.length < 5) return null;
  try {
    return inflateSync(Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength).subarray(4), { maxOutputLength: MAX_BLOB });
  } catch {
    return null;
  }
}

export function readQuickCues(blob: unknown, sampleRate: number): ForeignCue[] {
  const b = unpack(blob);
  if (!b || b.length < 8 || !(sampleRate > 0)) return [];
  const count = Number(b.readBigInt64BE(0));
  const out: ForeignCue[] = [];
  let o = 8;
  for (let i = 0; i < count && i < 64; i++) {
    if (o >= b.length) break;
    const len = b[o]!;
    if (o + 1 + len + 12 > b.length) break;
    const name = b.toString('utf8', o + 1, o + 1 + len);
    const at = b.readDoubleBE(o + 1 + len);
    o += 1 + len + 12;
    if (at >= 0 && Number.isFinite(at)) out.push({ pad: i < 8 ? i : null, timeMs: (at / sampleRate) * 1000, loopEndMs: null, name });
  }
  return out;
}

export function readLoops(blob: unknown, sampleRate: number): ForeignCue[] {
  if (!(blob instanceof Uint8Array) || blob.length < 8 || !(sampleRate > 0)) return [];
  const b = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const count = Number(b.readBigInt64LE(0));
  const out: ForeignCue[] = [];
  let o = 8;
  for (let i = 0; i < count && i < 64; i++) {
    if (o >= b.length) break;
    const len = b[o]!;
    const p = o + 1 + len;
    if (p + 22 > b.length) break;
    const start = b.readDoubleLE(p);
    const end = b.readDoubleLE(p + 8);
    if (b[p + 16] && b[p + 17] && start >= 0 && end > start) out.push({ pad: null, timeMs: (start / sampleRate) * 1000, loopEndMs: (end / sampleRate) * 1000, name: b.toString('utf8', o + 1, p) });
    o = p + 22;
  }
  return out;
}

/** Follows a "next" chain (0 ends it); anything a broken chain leaves out goes at the end. */
function chain<T extends { id: number; next: number }>(items: T[]): T[] {
  const targets = new Set(items.map((i) => i.next));
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: T[] = [];
  const seen = new Set<number>();
  for (let cur = items.find((i) => !targets.has(i.id)); cur && !seen.has(cur.id); cur = byId.get(cur.next)) {
    seen.add(cur.id);
    out.push(cur);
  }
  return [...out, ...items.filter((i) => !seen.has(i.id))];
}

export async function readEngineLibrary(dbPath: string): Promise<ForeignLibrary> {
  let bytes: Buffer;
  try {
    bytes = await fsp.readFile(dbPath);
  } catch {
    throw new ConvertError("Couldn't read the Engine DJ library.");
  }
  if (bytes.toString('latin1', 0, 15) !== 'SQLite format 3') throw new ConvertError('That is not an Engine DJ library (m.db).');
  const notes: string[] = [];
  const wal = await fsp.stat(`${dbPath}-wal`).catch(() => null);
  if (wal?.size) notes.push('Engine DJ is open or did not close cleanly, so its newest changes may be missing. Quit Engine DJ and import again to be sure.');
  // An in-memory copy can't use a write-ahead log: read it as a plain file.
  bytes[18] = 1;
  bytes[19] = 1;
  const db = await MemoryDatabase.fromBytes(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length));
  try {
    const cols = new Set(db.columns('Track'));
    if (!cols.size || !db.columns('PlaylistEntity').length) throw new ConvertError('This Engine DJ library is in an older layout (Engine Prime 1.x). Open it once in Engine DJ Desktop to update it.');
    // Track paths are relative to the "Engine Library" folder.
    const base = dirname(dirname(resolve(dbPath)));
    const perf = new Map<number, ForeignCue[]>();
    const source = db.columns('PerformanceData').length ? 'SELECT trackId AS id, trackData, quickCues, loops FROM PerformanceData' : 'SELECT id, trackData, quickCues, loops FROM Track';
    for (const r of db.all<{ id: number; trackData: unknown; quickCues: unknown; loops: unknown }>(source)) {
      const td = unpack(r.trackData);
      const rate = td && td.length >= 8 ? td.readDoubleBE(0) : 0;
      if (rate >= 8000 && rate <= 768_000) perf.set(Number(r.id), mergeLoops(readQuickCues(r.quickCues, rate), readLoops(r.loops, rate)));
    }
    const tracks: ForeignTrack[] = db
      .all<Record<string, unknown>>('SELECT id, path, filename, title, artist, album, genre, comment, label, year, rating, bpmAnalyzed, bpm, length FROM Track')
      .filter((r) => r.path)
      .map((r) => ({
        key: String(r.id),
        path: resolve(base, String(r.path)),
        title: String(r.title ?? ''),
        artist: String(r.artist ?? ''),
        album: String(r.album ?? ''),
        genre: String(r.genre ?? ''),
        comment: String(r.comment ?? ''),
        label: String(r.label ?? ''),
        year: Number(r.year) || null,
        rating: Math.max(0, Math.min(5, Math.round(Number(r.rating ?? 0) / 20))),
        bpm: Number(r.bpmAnalyzed) || Number(r.bpm) || 0,
        durationSec: Number(r.length) || 0,
        cues: perf.get(Number(r.id)) ?? [],
      }));
    const members = new Map<number, Array<{ id: number; next: number; track: string }>>();
    const uuid = db.get<{ U: string }>('SELECT uuid AS U FROM Information')?.U;
    let foreign = 0;
    for (const r of db.all<{ id: number; listId: number; trackId: number; next: number; U: string | null }>('SELECT id, listId, trackId, nextEntityId AS next, databaseUuid AS U FROM PlaylistEntity')) {
      const list = Number(r.listId);
      // Entries of another drive's library use that library's track numbers.
      const mine = !r.U || !uuid || r.U === uuid;
      if (!mine) foreign++;
      (members.get(list) ?? members.set(list, []).get(list)!).push({ id: Number(r.id), next: Number(r.next ?? 0), track: mine ? String(r.trackId) : '' });
    }
    if (foreign) notes.push(`${foreign} playlist entries point to tracks on another drive's Engine library and were left out.`);
    const lists = db.all<{ id: number; title: string; parent: number; next: number }>('SELECT id, title, parentListId AS parent, nextListId AS next FROM Playlist').map((l) => ({ id: Number(l.id), title: String(l.title ?? ''), parent: Number(l.parent ?? 0), next: Number(l.next ?? 0) }));
    const build = (parent: number, depth: number): ForeignPlaylist[] =>
      depth > 50
        ? []
        : chain(lists.filter((l) => l.parent === parent)).map((l) => {
            const own = members.get(l.id);
            const children = build(l.id, depth + 1);
            return { name: l.title, children, tracks: own ? chain(own).map((m) => m.track).filter(Boolean) : children.length ? null : [] };
          });
    return { app: 'engine', source: dbPath, tracks, playlists: build(0, 0), notes };
  } finally {
    db.close();
  }
}

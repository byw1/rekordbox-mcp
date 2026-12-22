/**
 * The library engine: turns master.db (+ WAL) into a plain, serialisable
 * snapshot of tracks, playlists, history and cues.
 *
 * Speed tricks, all invisible to callers:
 * - Rows come out of SQLite as one JSON string per table (see MemoryDatabase.all),
 *   not cell by cell across the WebAssembly boundary.
 * - The decrypted main database is kept between refreshes. While Rekordbox is
 *   running it only appends to master.db-wal, so a refresh decrypts just the WAL.
 * - Tracks whose row, lookups and My Tags are unchanged are reused as-is, so a
 *   refresh rebuilds only what Rekordbox actually changed.
 * - Snapshots can be saved to a cache file, so the next start skips decryption
 *   entirely when the library hasn't changed (see readSnapshotCache).
 *
 * This module has no dependency on library.ts so it can run in a worker thread
 * (engine-worker.ts) without pulling in the query layer.
 */
import { createHash } from 'node:crypto';
import { existsSync, promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import type { Cue, HistorySession, PlaylistNode, Track } from './library.js';
import { camelotCode, parseKey } from './keys.js';
import { toLocalPath } from './locate.js';
import { deviceSnapshot, isDeviceExport } from './device-snapshot.js';
import { matchesSmartList, parseSmartList } from './smartlist.js';
import { decryptDatabase } from './sqlcipher.js';
import { MemoryDatabase } from './sqlite.js';

/** Bump when the snapshot shape or the meaning of any field changes. */
export const SNAPSHOT_FORMAT = 2;

export interface FileStamp {
  db: string;
  wal: string;
}

export interface LibrarySnapshot {
  format: number;
  dbPath: string;
  /** File stamps the snapshot was built from. */
  stamp: FileStamp;
  dbVersion: string | null;
  walPages: number;
  tracks: Track[];
  /** Parallel to `tracks`: a hash of everything a Track was built from. */
  sigs: number[];
  playlists: PlaylistNode[];
  playlistMembers: Array<[string, string[]]>;
  histories: HistorySession[];
  historyMembers: Array<[string, string[]]>;
  /** created_at (ms) of the last entry of each history session. */
  historyLastAt: Array<[string, number | null]>;
  cues: Array<[string, Cue[]]>;
  /** Whether djmdSongHistory exists with the columns history needs. */
  hasHistory: boolean;
  builtAt: string;
  buildMs: number;
}

export interface BuildStats {
  /** Tracks rebuilt from their rows (the rest were reused). */
  rebuilt: number;
  reused: number;
  removed: number;
  /** True when only the WAL had to be decrypted. */
  walOnly: boolean;
  decryptMs: number;
  indexMs: number;
}

const HOT_CUE_SLOTS: Record<number, string> = { 1: 'A', 2: 'B', 3: 'C', 5: 'D', 6: 'E', 7: 'F', 8: 'G', 9: 'H' };

export function normalise(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function num(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

export function dateOnly(v: unknown): string | null {
  const s = str(v).trim();
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1]! : null;
}

/** Parses Rekordbox timestamps like "2026-12-16 21:04:05.123 +00:00" (UTC). */
export function parseRekordboxTime(v: unknown): number | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(v.trim());
  if (!m) return null;
  const zone = !m[4] || m[4] === 'Z' ? 'Z' : m[4].includes(':') ? m[4] : `${m[4].slice(0, 3)}:${m[4].slice(3)}`;
  const t = Date.parse(`${m[1]}T${m[2]}${(m[3] ?? '').slice(0, 4)}${zone}`);
  return Number.isNaN(t) ? null : t;
}

async function stampOf(path: string): Promise<string> {
  try {
    const s = await fsp.stat(path);
    return `${s.size}:${s.mtimeMs}:${s.ino}`;
  } catch {
    return 'missing';
  }
}

export async function fileStamp(dbPath: string): Promise<FileStamp> {
  const [db, wal] = await Promise.all([stampOf(dbPath), stampOf(dbPath + '-wal')]);
  return { db, wal };
}

export function sameStamp(a: FileStamp | null | undefined, b: FileStamp | null | undefined): boolean {
  return !!a && !!b && a.db === b.db && a.wal === b.wal;
}

// ------------------------------------------------------------------ schema helpers

class Schema {
  private tables: Set<string>;
  private columns = new Map<string, string[]>();
  constructor(private readonly db: MemoryDatabase) {
    this.tables = new Set(db.tables());
  }
  columnsOf(table: string): string[] {
    let cols = this.columns.get(table);
    if (!cols) {
      cols = this.tables.has(table) ? this.db.columns(table) : [];
      this.columns.set(table, cols);
    }
    return cols;
  }
  hasTable(name: string): boolean {
    return this.tables.has(name);
  }
  cols(table: string, wanted: string[]): string[] {
    const have = new Set(this.columnsOf(table));
    return wanted.filter((c) => have.has(c));
  }
  col(table: string, name: string, fallback = 'NULL'): string {
    return this.columnsOf(table).includes(name) ? `"${name}"` : fallback;
  }
  hasColumns(table: string, ...names: string[]): boolean {
    if (!this.hasTable(table)) return false;
    const have = this.columnsOf(table);
    return names.every((n) => have.includes(n));
  }
  notDeleted(alias: string, table: string): string {
    return this.columnsOf(table).includes('rb_local_deleted') ? `COALESCE(${alias}.rb_local_deleted,0)=0` : '1=1';
  }
}

// ------------------------------------------------------------------ snapshot builder

/** Fast 53-bit string hash (cyrb53): collisions are vanishingly unlikely for change detection. */
function hash53(s: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const CONTENT_COLS = ['ID', 'Title', 'ArtistID', 'AlbumID', 'GenreID', 'LabelID', 'RemixerID', 'KeyID', 'BPM', 'Length', 'Rating', 'ColorID', 'Commnt', 'ReleaseYear', 'DateCreated', 'StockDate', 'created_at', 'DJPlayCount', 'FolderPath', 'FileType', 'BitRate', 'Analysed', 'AnalysisDataPath', 'OrgArtistID', 'ComposerID', 'FileNameL', 'ReleaseDate', 'ServiceID'];

export interface PreviousBuild {
  tracks: readonly Track[];
  sigs: readonly number[];
}

/**
 * Reads every table Rekordbox Companion needs into a snapshot. When `prev` is
 * given, tracks whose inputs are unchanged are reused instead of rebuilt.
 */
export function buildSnapshot(db: MemoryDatabase, base: { dbPath: string; stamp: FileStamp; walPages: number }, prev?: PreviousBuild | null): { snapshot: LibrarySnapshot; stats: Pick<BuildStats, 'rebuilt' | 'reused' | 'removed'> } {
  const t0 = performance.now();
  const sc = new Schema(db);
  const lookup = (table: string): Map<string, string> => {
    const m = new Map<string, string>();
    if (!sc.hasColumns(table, 'ID')) return m;
    const have = sc.columnsOf(table);
    const nameCol = ['Name', 'ScaleName', 'Commnt'].find((c) => have.includes(c));
    if (!nameCol) return m;
    for (const r of db.all<{ ID: unknown; N: unknown }>(`SELECT ID, ${nameCol} AS N FROM ${table}`)) m.set(str(r.ID), str(r.N));
    return m;
  };
  const artists = lookup('djmdArtist');
  const albums = lookup('djmdAlbum');
  const genres = lookup('djmdGenre');
  const labels = lookup('djmdLabel');
  const keys = lookup('djmdKey');
  const colors = lookup('djmdColor');
  const albumArtist = new Map<string, string>();
  if (sc.hasColumns('djmdAlbum', 'ID', 'AlbumArtistID')) {
    for (const r of db.all<{ ID: unknown; A: unknown }>('SELECT ID, AlbumArtistID AS A FROM djmdAlbum')) albumArtist.set(str(r.ID), artists.get(str(r.A)) ?? '');
  }

  const myTagNames = lookup('djmdMyTag');
  const tagsByTrack = new Map<string, string[]>();
  const tagIdsByTrack = new Map<string, string[]>();
  if (sc.hasColumns('djmdSongMyTag', 'ContentID', 'MyTagID')) {
    for (const r of db.all<{ C: unknown; T: unknown }>(`SELECT ContentID AS C, MyTagID AS T FROM djmdSongMyTag s WHERE ${sc.notDeleted('s', 'djmdSongMyTag')}`)) {
      const c = str(r.C);
      const ids = tagIdsByTrack.get(c) ?? [];
      ids.push(str(r.T));
      tagIdsByTrack.set(c, ids);
      const name = myTagNames.get(str(r.T));
      if (!name) continue;
      const list = tagsByTrack.get(c) ?? [];
      list.push(name);
      tagsByTrack.set(c, list);
    }
  }

  const c = sc.cols('djmdContent', CONTENT_COLS);
  if (!c.includes('ID')) throw new Error('This library has no track table Rekordbox Companion can read (djmdContent.ID is missing).');
  const rows = db.all(`SELECT ${c.join(',')} FROM djmdContent t WHERE ${sc.notDeleted('t', 'djmdContent')}`);

  const prevById = new Map<string, { t: Track; sig: number }>();
  if (prev) for (let i = 0; i < prev.tracks.length; i++) prevById.set(prev.tracks[i]!.id, { t: prev.tracks[i]!, sig: prev.sigs[i]! });

  const tracks: Track[] = new Array(rows.length);
  const sigs: number[] = new Array(rows.length);
  let rebuilt = 0;
  let reused = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const id = str(r.ID);
    // Everything this Track is derived from: its own columns plus the names
    // its foreign keys resolve to and its My Tags.
    const fk = (map: Map<string, string>, k: string) => map.get(str(r[k])) ?? '';
    let raw = '';
    for (const col of c) raw += str(r[col]) + '\u0001';
    raw += [fk(artists, 'ArtistID'), fk(albums, 'AlbumID'), fk(genres, 'GenreID'), fk(labels, 'LabelID'), fk(artists, 'RemixerID'), fk(keys, 'KeyID'), fk(colors, 'ColorID'), fk(albumArtist, 'AlbumID'), fk(artists, 'OrgArtistID'), fk(artists, 'ComposerID'), (tagsByTrack.get(id) ?? []).join('\u0002'), (tagIdsByTrack.get(id) ?? []).join('\u0002')].join('\u0001');
    const sig = hash53(raw);
    const old = prevById.get(id);
    if (old && old.sig === sig) {
      tracks[i] = old.t;
      sigs[i] = sig;
      reused++;
      continue;
    }
    rebuilt++;
    sigs[i] = sig;
    const keyRaw = keys.get(str(r.KeyID)) ?? '';
    const k = parseKey(keyRaw);
    const rawPath = str(r.FolderPath);
    const streaming = num(r.ServiceID) > 0 || /^(soundcloud|beatport|tidal|spotify|applemusic|beatsource)[:/]/i.test(rawPath);
    const path = streaming ? rawPath : toLocalPath(rawPath);
    // Rating is 0–5 in master.db; tolerate 0–255 (POPM-style) values from other sources.
    const rawRating = num(r.Rating);
    const rating = rawRating > 5 ? Math.round(rawRating / 51) : rawRating;
    const t: Track = {
      id,
      title: str(r.Title),
      artist: artists.get(str(r.ArtistID)) ?? '',
      album: albums.get(str(r.AlbumID)) ?? '',
      genre: genres.get(str(r.GenreID)) ?? '',
      label: labels.get(str(r.LabelID)) ?? '',
      remixer: artists.get(str(r.RemixerID)) ?? '',
      key: keyRaw,
      camelot: camelotCode(k),
      bpm: Math.round(num(r.BPM)) / 100,
      durationSec: num(r.Length),
      rating: Math.min(5, Math.max(0, rating)),
      color: colors.get(str(r.ColorID)) || null,
      comment: str(r.Commnt),
      year: num(r.ReleaseYear) || null,
      dateAdded: dateOnly(r.StockDate) ?? dateOnly(r.DateCreated) ?? dateOnly(r.created_at),
      playCount: num(r.DJPlayCount),
      path,
      fileType: str(r.FileType),
      bitrate: num(r.BitRate),
      myTags: tagsByTrack.get(id) ?? [],
      analysed: r.Analysed === undefined ? true : num(r.Analysed) > 0,
      isSample: /[\\/]PioneerDJ[\\/]Sampler[\\/]/i.test(path),
      source: streaming ? 'streaming' : 'local',
      anlzPath: str(r.AnalysisDataPath) || null,
      _key: k,
      _text: '',
      _smart: {
        title: str(r.Title),
        artist: artists.get(str(r.ArtistID)) ?? '',
        album: albums.get(str(r.AlbumID)) ?? '',
        albumArtist: albumArtist.get(str(r.AlbumID)) ?? '',
        originalArtist: artists.get(str(r.OrgArtistID)) ?? '',
        composer: artists.get(str(r.ComposerID)) ?? '',
        remixer: artists.get(str(r.RemixerID)) ?? '',
        genre: genres.get(str(r.GenreID)) ?? '',
        label: labels.get(str(r.LabelID)) ?? '',
        key: keyRaw,
        comment: str(r.Commnt),
        fileName: str(r.FileNameL) || path.split(/[\\/]/).pop() || '',
        bpm100: num(r.BPM),
        rating,
        playCount: num(r.DJPlayCount),
        durationSec: num(r.Length),
        year: num(r.ReleaseYear),
        colorId: str(r.ColorID),
        myTagIds: tagIdsByTrack.get(id) ?? [],
        stockDate: dateOnly(r.StockDate),
        createdAt: dateOnly(r.created_at) ?? dateOnly(r.DateCreated),
        releaseDate: dateOnly(r.ReleaseDate),
      },
    };
    t._text = normalise([t.title, t.artist, t.album, t.genre, t.label, t.remixer, t.comment, ...t.myTags].join(' \u0001 '));
    tracks[i] = t;
  }
  const removed = prev ? prev.tracks.length - reused : 0;
  const byId = new Set(tracks.map((t) => t.id));

  // Playlists
  const playlistMembers = new Map<string, string[]>();
  if (sc.hasColumns('djmdSongPlaylist', 'PlaylistID', 'ContentID')) {
    for (const r of db.all<{ P: unknown; C: unknown }>(`SELECT PlaylistID AS P, ContentID AS C FROM djmdSongPlaylist s WHERE ${sc.notDeleted('s', 'djmdSongPlaylist')} ORDER BY PlaylistID, ${sc.col('djmdSongPlaylist', 'TrackNo', 'rowid')}`)) {
      const p = str(r.P);
      const list = playlistMembers.get(p);
      if (list) list.push(str(r.C));
      else playlistMembers.set(p, [str(r.C)]);
    }
  }
  const playlists: PlaylistNode[] = [];
  if (sc.hasColumns('djmdPlaylist', 'ID')) {
    const pc = (n: string, fb = 'NULL') => sc.col('djmdPlaylist', n, fb);
    for (const r of db.all(`SELECT ID, ${pc('Name')} AS Name, ${pc('Attribute', '0')} AS Attribute, ${pc('ParentID')} AS ParentID, ${pc('SmartList')} AS SmartList FROM djmdPlaylist p WHERE ${sc.notDeleted('p', 'djmdPlaylist')} ORDER BY ${pc('Seq', 'rowid')}`)) {
      const attr = num(r.Attribute);
      if (attr !== 0 && attr !== 1 && attr !== 4) continue; // skip system/hidden lists
      const id = str(r.ID);
      const parent = str(r.ParentID);
      if (attr === 4) {
        const def = parseSmartList(str(r.SmartList));
        if (def) playlistMembers.set(id, tracks.filter((t) => !t.isSample && matchesSmartList(def, t._smart)).map((t) => t.id));
      }
      playlists.push({
        id,
        name: str(r.Name),
        kind: attr === 1 ? 'folder' : attr === 4 ? 'smart' : 'playlist',
        parentId: parent && parent !== 'root' ? parent : null,
        trackCount: (playlistMembers.get(id) ?? []).filter((x) => byId.has(x)).length,
      });
    }
  }
  // A playlist whose parent folder is gone shows at the top level.
  const folderIds = new Set(playlists.filter((p) => p.kind === 'folder').map((p) => p.id));
  for (const p of playlists) if (p.parentId && !folderIds.has(p.parentId)) p.parentId = null;

  // History
  const histories: HistorySession[] = [];
  const historyMembers = new Map<string, string[]>();
  const historyLastAt = new Map<string, number | null>();
  const hasHistory = sc.hasColumns('djmdSongHistory', 'HistoryID', 'ContentID');
  if (hasHistory) {
    const created = sc.col('djmdSongHistory', 'created_at');
    const order = sc.col('djmdSongHistory', 'TrackNo', 'rowid');
    for (const r of db.all<{ H: unknown; C: unknown; T: unknown }>(`SELECT HistoryID AS H, ContentID AS C, ${created} AS T FROM djmdSongHistory s WHERE ${sc.notDeleted('s', 'djmdSongHistory')} ORDER BY HistoryID, ${order}`)) {
      const h = str(r.H);
      let list = historyMembers.get(h);
      if (!list) historyMembers.set(h, (list = []));
      list.push(str(r.C));
      historyLastAt.set(h, parseRekordboxTime(r.T));
    }
  }
  if (sc.hasColumns('djmdHistory', 'ID') && hasHistory) {
    const hc = (n: string, fb = 'NULL') => sc.col('djmdHistory', n, fb);
    for (const r of db.all(`SELECT ID, ${hc('Name')} AS Name, ${hc('Attribute', '0')} AS Attribute, ${hc('DateCreated')} AS DateCreated FROM djmdHistory h WHERE ${sc.notDeleted('h', 'djmdHistory')}`)) {
      if (num(r.Attribute) === 1) continue; // folder
      const id = str(r.ID);
      // Count only plays of tracks that still exist, so counts match historyTracks().
      const count = (historyMembers.get(id) ?? []).filter((x) => byId.has(x)).length;
      histories.push({ id, name: str(r.Name), date: dateOnly(r.DateCreated) ?? dateOnly(/(\d{4}-\d{2}-\d{2})/.exec(str(r.Name))?.[1]), trackCount: count });
    }
    histories.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  }

  // Cues (one read for the whole library instead of one query per track)
  const cues = new Map<string, Cue[]>();
  if (sc.hasColumns('djmdCue', 'ContentID', 'InMsec')) {
    const cc = sc.cols('djmdCue', ['InMsec', 'OutMsec', 'Kind', 'Comment']);
    for (const r of db.all(`SELECT ContentID AS __C, ${cc.join(',')} FROM djmdCue c WHERE ${sc.notDeleted('c', 'djmdCue')} ORDER BY ContentID, InMsec`)) {
      const kind = num(r.Kind);
      const out = num(r.OutMsec);
      const cue: Cue = {
        kind: kind === 0 ? 'memory' : 'hot',
        slot: kind === 0 ? null : HOT_CUE_SLOTS[kind] ?? null,
        timeMs: num(r.InMsec),
        loopEndMs: out > 0 ? out : null,
        comment: str(r.Comment),
        color: null,
      };
      const id = str(r.__C);
      const list = cues.get(id);
      if (list) list.push(cue);
      else cues.set(id, [cue]);
    }
  }

  const dbVersion = sc.hasColumns('djmdProperty', 'DBVersion') ? str(db.get<{ V: unknown }>('SELECT DBVersion AS V FROM djmdProperty LIMIT 1')?.V) || null : null;

  return {
    snapshot: {
      format: SNAPSHOT_FORMAT,
      dbPath: base.dbPath,
      stamp: base.stamp,
      dbVersion,
      walPages: base.walPages,
      tracks,
      sigs,
      playlists,
      playlistMembers: [...playlistMembers],
      histories,
      historyMembers: [...historyMembers],
      historyLastAt: [...historyLastAt],
      cues: [...cues],
      hasHistory,
      builtAt: new Date().toISOString(),
      buildMs: Math.round(performance.now() - t0),
    },
    stats: { rebuilt, reused, removed: Math.max(0, removed) },
  };
}

// ------------------------------------------------------------------ disk cache

const CACHE_MAGIC = 'RBC-SNAPSHOT';

export function cacheFileFor(cacheDir: string, dbPath: string): string {
  const id = createHash('sha1').update(dbPath).digest('hex').slice(0, 16);
  return join(cacheDir, `library-${id}.v8`);
}

/** Reads a cached snapshot; null when missing, stale or unreadable. */
export async function readSnapshotCache(cacheDir: string, dbPath: string, stamp?: FileStamp): Promise<LibrarySnapshot | null> {
  const file = cacheFileFor(cacheDir, dbPath);
  if (!existsSync(file)) return null;
  try {
    const data = deserialize(await fsp.readFile(file)) as { magic: string; snapshot: LibrarySnapshot };
    const s = data?.snapshot;
    if (data?.magic !== CACHE_MAGIC || s?.format !== SNAPSHOT_FORMAT || s.dbPath !== dbPath) return null;
    if (stamp && !sameStamp(stamp, s.stamp)) return null;
    return s;
  } catch {
    return null;
  }
}

/** Writes a snapshot atomically (temp file + rename). Failures are ignored: the cache is optional. */
export async function writeSnapshotCache(cacheDir: string, snapshot: LibrarySnapshot): Promise<void> {
  try {
    await fsp.mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const file = cacheFileFor(cacheDir, snapshot.dbPath);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, serialize({ magic: CACHE_MAGIC, snapshot }), { mode: 0o600 });
    await fsp.rename(tmp, file);
  } catch {
    // Read-only disk, full disk, antivirus lock… the library still works without it.
  }
}

// ------------------------------------------------------------------ engine

export interface EngineOptions {
  dbPath: string;
  /** Folder for the snapshot cache; omit to disable it. */
  cacheDir?: string | null;
}

export interface EngineResult {
  snapshot: LibrarySnapshot;
  stats: BuildStats;
}

/**
 * Owns the expensive state between refreshes (decrypted main database, the
 * previous snapshot) so each refresh does as little work as possible.
 * Runs in-process or inside engine-worker.ts.
 */
export class LibraryEngine {
  private plainMain: { stamp: string; buf: Buffer; salt: Buffer } | null = null;
  private prev: LibrarySnapshot | null = null;
  private seeded = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly opts: EngineOptions) {}

  /** Uses an already-loaded snapshot (e.g. from the disk cache) as the base for the next build. */
  seed(snapshot: LibrarySnapshot): void {
    this.prev = snapshot;
    this.seeded = true;
  }

  /** The snapshot the next build will reuse tracks from. */
  get previous(): LibrarySnapshot | null {
    return this.prev;
  }

  /** Loads the cached snapshot (any age) as the base for the next build. */
  async prime(): Promise<void> {
    const { dbPath, cacheDir } = this.opts;
    if (!this.prev && !this.seeded && cacheDir) {
      this.seeded = true;
      this.prev = await readSnapshotCache(cacheDir, dbPath);
    }
  }

  /** Builds a fresh snapshot. Returns the open database too when `keepDb` is set. */
  async build(keepDb = false): Promise<EngineResult & { db?: MemoryDatabase }> {
    const { dbPath, cacheDir } = this.opts;
    await this.prime();
    const stamp = await fileStamp(dbPath);
    if (isDeviceExport(dbPath)) return this.buildDevice(stamp);
    const walPath = dbPath + '-wal';
    const t0 = performance.now();
    const reuseMain = this.plainMain && this.plainMain.stamp === stamp.db;
    const [dbBytes, walBytes] = await Promise.all([
      reuseMain ? Promise.resolve(null) : fsp.readFile(dbPath),
      existsSync(walPath) ? fsp.readFile(walPath).catch(() => null) : Promise.resolve(null),
    ]);
    const dec = decryptDatabase(dbBytes ?? (null as unknown as Buffer), walBytes, undefined, {
      plainMain: reuseMain ? this.plainMain! : undefined,
      keepPlainMain: true,
    });
    if (dec.plainMain) this.plainMain = { stamp: stamp.db, ...dec.plainMain };
    const decryptMs = performance.now() - t0;
    const db = await MemoryDatabase.fromBytes(dec.bytes);
    try {
      const t1 = performance.now();
      const { snapshot, stats } = buildSnapshot(db, { dbPath, stamp, walPages: dec.walPages }, this.prev);
      this.prev = snapshot;
      const result = {
        snapshot,
        stats: { ...stats, walOnly: !!reuseMain, decryptMs: Math.round(decryptMs), indexMs: Math.round(performance.now() - t1) },
      };
      if (cacheDir) this.writing = this.writing.then(() => writeSnapshotCache(cacheDir, snapshot));
      if (keepDb) return { ...result, db };
      db.close();
      return result;
    } catch (e) {
      db.close();
      throw e;
    }
  }

  /** Builds the snapshot from a USB stick's export.pdb instead of a master.db. */
  private async buildDevice(stamp: FileStamp): Promise<EngineResult> {
    const { dbPath, cacheDir } = this.opts;
    const t0 = performance.now();
    const snapshot = deviceSnapshot(await fsp.readFile(dbPath), { dbPath, stamp });
    const removed = this.prev?.tracks.length ?? 0;
    this.prev = snapshot;
    if (cacheDir) this.writing = this.writing.then(() => writeSnapshotCache(cacheDir, snapshot));
    return { snapshot, stats: { rebuilt: snapshot.tracks.length, reused: 0, removed, walOnly: false, decryptMs: 0, indexMs: Math.round(performance.now() - t0) } };
  }

  /** Opens the current library as a SQLite database (for raw SQL), reusing the decrypted main file. */
  async openDatabase(): Promise<MemoryDatabase> {
    const { dbPath } = this.opts;
    if (isDeviceExport(dbPath)) throw new Error("A USB stick's library isn't a SQL database. Use the search and playlist tools instead.");
    const stamp = await fileStamp(dbPath);
    const walPath = dbPath + '-wal';
    const reuseMain = this.plainMain && this.plainMain.stamp === stamp.db;
    const [dbBytes, walBytes] = await Promise.all([
      reuseMain ? Promise.resolve(null) : fsp.readFile(dbPath),
      existsSync(walPath) ? fsp.readFile(walPath).catch(() => null) : Promise.resolve(null),
    ]);
    const dec = decryptDatabase(dbBytes ?? (null as unknown as Buffer), walBytes, undefined, {
      plainMain: reuseMain ? this.plainMain! : undefined,
      keepPlainMain: true,
    });
    if (dec.plainMain) this.plainMain = { stamp: stamp.db, ...dec.plainMain };
    return MemoryDatabase.fromBytes(dec.bytes);
  }

  /** Resolves once any background cache write has finished. */
  idle(): Promise<void> {
    return this.writing;
  }

  /** Drops the cached decrypted file (frees memory). */
  forget(): void {
    this.plainMain = null;
  }
}

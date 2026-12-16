/**
 * RekordboxLibrary: a fast, read-only, in-memory view of a Rekordbox 6/7 library.
 *
 * - Reads master.db (+ any WAL) into memory and decrypts it; never writes.
 * - Denormalises tracks into plain objects once, so searches are microseconds.
 * - Reloads automatically when Rekordbox saves (call `refresh()`; cheap no-op
 *   when nothing changed).
 */
import { promises as fsp, existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { parseAnlz, type AnlzData } from './anlz.js';
import { camelotCode, harmonicMove, harmonicScore, keyName, parseKey, tempoDistance, type CamelotKey, type HarmonicMove } from './keys.js';
import { locateLibrary, toLocalPath, type LibraryLocation } from './locate.js';
import { explainMissingLibrary, problemText, type FriendlyProblem } from './problems.js';
import { decryptDatabase } from './sqlcipher.js';
import { MemoryDatabase, type BindValue } from './sqlite.js';
import { matchesSmartList, parseSmartList, type SmartFields, type SmartListDef } from './smartlist.js';

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  label: string;
  remixer: string;
  /** Key as Rekordbox shows it */
  key: string;
  /** Camelot code, e.g. "8A" */
  camelot: string | null;
  bpm: number;
  durationSec: number;
  /** 0–5 stars */
  rating: number;
  color: string | null;
  comment: string;
  year: number | null;
  dateAdded: string | null;
  playCount: number;
  path: string;
  fileType: string;
  bitrate: number;
  myTags: string[];
  analysed: boolean;
  /** Built-in Rekordbox sampler sounds */
  isSample: boolean;
  /** Local file, or a streaming service track (Beatport, SoundCloud, TIDAL…) */
  source: 'local' | 'streaming';
  /** Internal: ANLZ .DAT path relative to the share folder */
  anlzPath: string | null;
  /** Internal: parsed key for scoring */
  _key: CamelotKey | null;
  /** Internal: normalised search text */
  _text: string;
  /** Internal: fields for smart playlist rules */
  _smart: SmartFields;
}

export type PublicTrack = Omit<Track, '_key' | '_text' | '_smart' | 'anlzPath' | 'isSample'>;

export interface PlaylistNode {
  id: string;
  name: string;
  kind: 'playlist' | 'folder' | 'smart';
  parentId: string | null;
  trackCount: number;
  children?: PlaylistNode[];
}

export interface HistorySession {
  id: string;
  name: string;
  date: string | null;
  trackCount: number;
}

export interface Cue {
  kind: 'hot' | 'memory';
  /** Hot cue letter A–H for hot cues */
  slot: string | null;
  timeMs: number;
  loopEndMs: number | null;
  comment: string;
  color: string | null;
}

export interface SearchQuery {
  text?: string;
  artist?: string;
  genre?: string;
  label?: string;
  bpmMin?: number;
  bpmMax?: number;
  /** Also match half/double time when filtering BPM */
  halfDouble?: boolean;
  /** Exact key (any notation) */
  key?: string;
  /** Keys that mix harmonically with this key */
  compatibleWithKey?: string;
  minRating?: number;
  color?: string;
  myTag?: string;
  playlistId?: string;
  addedAfter?: string;
  addedBefore?: string;
  yearMin?: number;
  yearMax?: number;
  playCountMin?: number;
  playCountMax?: number;
  includeSamples?: boolean;
  sort?: 'relevance' | 'title' | 'artist' | 'bpm' | 'key' | 'dateAdded' | 'rating' | 'playCount' | 'duration' | 'random';
  descending?: boolean;
  limit?: number;
  offset?: number;
}

export interface SearchResult {
  total: number;
  tracks: PublicTrack[];
}

export interface Suggestion {
  track: PublicTrack;
  score: number;
  keyMove: HarmonicMove | null;
  tempoShiftPct: number;
  reason: string;
}

export interface LibraryStats {
  dbPath: string;
  loadedAt: string;
  loadMs: number;
  rekordboxDbVersion: string | null;
  tracks: number;
  playlists: number;
  smartPlaylists: number;
  historySessions: number;
  myTags: number;
  totalHours: number;
  unanalysed: number;
  withoutKey: number;
  topGenres: Array<{ name: string; count: number }>;
  bpmRange: { min: number; max: number; median: number } | null;
  includesUncheckpointedChanges: boolean;
}

const HOT_CUE_SLOTS: Record<number, string> = { 1: 'A', 2: 'B', 3: 'C', 5: 'D', 6: 'E', 7: 'F', 8: 'G', 9: 'H' };

/** One shared collator: String#localeCompare with options builds a new one per call (slow). */
const BASE_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' });

export function normalise(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

function dateOnly(v: unknown): string | null {
  const s = str(v).trim();
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1]! : null;
}

export function toPublic(t: Track): PublicTrack {
  const { _key, _text, _smart, anlzPath, isSample, ...rest } = t;
  void _key; void _text; void _smart; void anlzPath; void isSample;
  return rest;
}

interface FileStamp {
  db: string;
  wal: string;
}

async function stamp(path: string): Promise<string> {
  try {
    const s = await fsp.stat(path);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return 'missing';
  }
}

export interface OpenOptions {
  /** Path to master.db or its folder. Auto-detected when omitted. */
  path?: string | null;
}

export class LibraryNotFoundError extends Error {
  /** Why it wasn't found and what to do, in plain language. */
  readonly problem: FriendlyProblem;
  constructor(problem?: FriendlyProblem) {
    const p = problem ?? {
      code: 'not-found',
      title: "Couldn't find a Rekordbox library on this computer.",
      fix: 'Open Rekordbox once so it creates its library, or set the library location in the extension settings.',
    };
    super(problemText(p));
    this.problem = p;
    this.name = 'LibraryNotFoundError';
  }
}

export class RekordboxLibrary {
  private db!: MemoryDatabase;
  private stampCache!: FileStamp;
  private loadedAt = new Date();
  private loadMs = 0;
  private walPages = 0;
  private dbVersion: string | null = null;

  tracks: Track[] = [];
  private byId = new Map<string, Track>();
  private playlistsFlat: PlaylistNode[] = [];
  private playlistMembers = new Map<string, string[]>();
  private smartDefs = new Map<string, SmartListDef>();
  private historyList: HistorySession[] = [];
  private refreshing: Promise<boolean> | null = null;

  private constructor(readonly location: LibraryLocation) {}

  static async open(opts: OpenOptions = {}): Promise<RekordboxLibrary> {
    const loc = locateLibrary(opts.path);
    if (!loc) throw new LibraryNotFoundError(explainMissingLibrary(opts.path));
    const lib = new RekordboxLibrary(loc);
    await lib.load();
    return lib;
  }

  /** Opens a library from an explicit master.db path (tests, tools). */
  static async openFile(dbPath: string, dataDir?: string): Promise<RekordboxLibrary> {
    const lib = new RekordboxLibrary({ dbPath, dataDir: dataDir ?? join(dbPath, '..'), source: 'override' });
    await lib.load();
    return lib;
  }

  private async currentStamp(): Promise<FileStamp> {
    const [db, wal] = await Promise.all([stamp(this.location.dbPath), stamp(this.location.dbPath + '-wal')]);
    return { db, wal };
  }

  private async load(): Promise<void> {
    const t0 = performance.now();
    const before = await this.currentStamp();
    const walPath = this.location.dbPath + '-wal';
    const [dbBytes, walBytes] = await Promise.all([
      fsp.readFile(this.location.dbPath),
      existsSync(walPath) ? fsp.readFile(walPath).catch(() => null) : Promise.resolve(null),
    ]);
    const dec = decryptDatabase(dbBytes, walBytes);
    const db = await MemoryDatabase.fromBytes(dec.bytes);
    const old = this.db;
    this.db = db;
    this.schemaCache = null;
    try {
      this.index();
    } catch (e) {
      // Put the previous snapshot back exactly as it was, so a failed reload
      // never leaves half-new, half-old data behind.
      db.close();
      if (old) {
        this.db = old;
        this.schemaCache = null;
        this.index();
      }
      throw e;
    }
    this.walPages = dec.walPages;
    old?.close();
    this.stampCache = before;
    this.loadedAt = new Date();
    this.loadMs = Math.round(performance.now() - t0);
  }

  /**
   * Reloads if Rekordbox changed the library since the last load.
   * Returns true when a reload happened. Safe to call often.
   */
  async refresh(): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const now = await this.currentStamp();
        if (now.db === this.stampCache.db && now.wal === this.stampCache.wal) return false;
        try {
          await this.load();
          return true;
        } catch {
          // Rekordbox may be mid-write; keep the last good snapshot.
          return false;
        }
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  private cols(table: string, wanted: string[]): string[] {
    const have = new Set(this.columnsOf(table));
    return wanted.filter((c) => have.has(c));
  }

  private schemaCache: { tables: Set<string>; columns: Map<string, string[]> } | null = null;

  private columnsOf(table: string): string[] {
    const cache = (this.schemaCache ??= { tables: new Set(this.db.tables()), columns: new Map() });
    let cols = cache.columns.get(table);
    if (!cols) {
      cols = cache.tables.has(table) ? this.db.columns(table) : [];
      cache.columns.set(table, cols);
    }
    return cols;
  }

  private hasTable(name: string): boolean {
    this.columnsOf(name);
    return this.schemaCache!.tables.has(name);
  }

  /** The column itself if the table has it, otherwise a SQL fallback (NULL). */
  private col(table: string, name: string, fallback = 'NULL'): string {
    return this.columnsOf(table).includes(name) ? `"${name}"` : fallback;
  }

  /** True when the table exists and has every listed column (the ones we can't do without). */
  private hasColumns(table: string, ...names: string[]): boolean {
    if (!this.hasTable(table)) return false;
    const have = this.columnsOf(table);
    return names.every((n) => have.includes(n));
  }

  private notDeleted(alias: string, table: string): string {
    return this.columnsOf(table).includes('rb_local_deleted') ? `COALESCE(${alias}.rb_local_deleted,0)=0` : '1=1';
  }

  private index(): void {
    const db = this.db;
    const lookup = (table: string): Map<string, string> => {
      const m = new Map<string, string>();
      if (!this.hasColumns(table, 'ID')) return m;
      const have = this.columnsOf(table);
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
    if (this.hasColumns('djmdAlbum', 'ID', 'AlbumArtistID')) {
      for (const r of db.all<{ ID: unknown; A: unknown }>('SELECT ID, AlbumArtistID AS A FROM djmdAlbum')) albumArtist.set(str(r.ID), artists.get(str(r.A)) ?? '');
    }

    const myTagNames = lookup('djmdMyTag');
    const tagsByTrack = new Map<string, string[]>();
    const tagIdsByTrack = new Map<string, string[]>();
    if (this.hasColumns('djmdSongMyTag', 'ContentID', 'MyTagID')) {
      for (const r of db.all<{ C: unknown; T: unknown }>(`SELECT ContentID AS C, MyTagID AS T FROM djmdSongMyTag s WHERE ${this.notDeleted('s', 'djmdSongMyTag')}`)) {
        const ids = tagIdsByTrack.get(str(r.C)) ?? [];
        ids.push(str(r.T));
        tagIdsByTrack.set(str(r.C), ids);
        const name = myTagNames.get(str(r.T));
        if (!name) continue;
        const list = tagsByTrack.get(str(r.C)) ?? [];
        list.push(name);
        tagsByTrack.set(str(r.C), list);
      }
    }

    const wanted = ['ID', 'Title', 'ArtistID', 'AlbumID', 'GenreID', 'LabelID', 'RemixerID', 'KeyID', 'BPM', 'Length', 'Rating', 'ColorID', 'Commnt', 'ReleaseYear', 'DateCreated', 'StockDate', 'created_at', 'DJPlayCount', 'FolderPath', 'FileType', 'BitRate', 'Analysed', 'AnalysisDataPath', 'OrgArtistID', 'ComposerID', 'FileNameL', 'ReleaseDate', 'ServiceID'];
    const c = this.cols('djmdContent', wanted);
    if (!c.includes('ID')) throw new Error('This library has no track table Rekordbox Companion can read (djmdContent.ID is missing).');
    const rows = db.all(`SELECT ${c.join(',')} FROM djmdContent t WHERE ${this.notDeleted('t', 'djmdContent')}`);
    const tracks: Track[] = [];
    for (const r of rows) {
      const id = str(r.ID);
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
      tracks.push(t);
    }
    this.tracks = tracks;
    this.byId = new Map(tracks.map((t) => [t.id, t]));

    // Playlists
    this.playlistMembers = new Map();
    if (this.hasColumns('djmdSongPlaylist', 'PlaylistID', 'ContentID')) {
      for (const r of db.all<{ P: unknown; C: unknown }>(`SELECT PlaylistID AS P, ContentID AS C FROM djmdSongPlaylist s WHERE ${this.notDeleted('s', 'djmdSongPlaylist')} ORDER BY PlaylistID, ${this.col('djmdSongPlaylist', 'TrackNo', 'rowid')}`)) {
        const list = this.playlistMembers.get(str(r.P)) ?? [];
        list.push(str(r.C));
        this.playlistMembers.set(str(r.P), list);
      }
    }
    this.playlistsFlat = [];
    this.smartDefs = new Map();
    if (this.hasColumns('djmdPlaylist', 'ID')) {
      const pc = (n: string, fb = 'NULL') => this.col('djmdPlaylist', n, fb);
      for (const r of db.all(`SELECT ID, ${pc('Name')} AS Name, ${pc('Attribute', '0')} AS Attribute, ${pc('ParentID')} AS ParentID, ${pc('SmartList')} AS SmartList FROM djmdPlaylist p WHERE ${this.notDeleted('p', 'djmdPlaylist')} ORDER BY ${pc('Seq', 'rowid')}`)) {
        const attr = num(r.Attribute);
        if (attr !== 0 && attr !== 1 && attr !== 4) continue; // skip system/hidden lists
        const id = str(r.ID);
        const parent = str(r.ParentID);
        if (attr === 4) {
          const def = parseSmartList(str(r.SmartList));
          if (def) {
            this.smartDefs.set(id, def);
            this.playlistMembers.set(id, tracks.filter((t) => !t.isSample && matchesSmartList(def, t._smart)).map((t) => t.id));
          }
        }
        this.playlistsFlat.push({
          id,
          name: str(r.Name),
          kind: attr === 1 ? 'folder' : attr === 4 ? 'smart' : 'playlist',
          parentId: parent && parent !== 'root' ? parent : null,
          trackCount: (this.playlistMembers.get(id) ?? []).filter((x) => this.byId.has(x)).length,
        });
      }
    }

    // A playlist whose parent folder is gone shows at the top level.
    const folderIds = new Set(this.playlistsFlat.filter((p) => p.kind === 'folder').map((p) => p.id));
    for (const p of this.playlistsFlat) if (p.parentId && !folderIds.has(p.parentId)) p.parentId = null;

    // History
    this.historyList = [];
    if (this.hasColumns('djmdHistory', 'ID') && this.hasColumns('djmdSongHistory', 'HistoryID', 'ContentID')) {
      const counts = new Map<string, number>();
      // Count only plays of tracks that still exist, so counts match historyTracks().
      for (const r of db.all<{ H: unknown; C: unknown }>(`SELECT HistoryID AS H, ContentID AS C FROM djmdSongHistory s WHERE ${this.notDeleted('s', 'djmdSongHistory')}`)) {
        if (this.byId.has(str(r.C))) counts.set(str(r.H), (counts.get(str(r.H)) ?? 0) + 1);
      }
      const hc = (n: string, fb = 'NULL') => this.col('djmdHistory', n, fb);
      for (const r of db.all(`SELECT ID, ${hc('Name')} AS Name, ${hc('Attribute', '0')} AS Attribute, ${hc('DateCreated')} AS DateCreated FROM djmdHistory h WHERE ${this.notDeleted('h', 'djmdHistory')}`)) {
        if (num(r.Attribute) === 1) continue; // folder
        const id = str(r.ID);
        this.historyList.push({ id, name: str(r.Name), date: dateOnly(r.DateCreated) ?? dateOnly(/(\d{4}-\d{2}-\d{2})/.exec(str(r.Name))?.[1]), trackCount: counts.get(id) ?? 0 });
      }
      this.historyList.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
    }

    this.dbVersion = this.hasColumns('djmdProperty', 'DBVersion') ? str(db.get<{ V: unknown }>('SELECT DBVersion AS V FROM djmdProperty LIMIT 1')?.V) || null : null;
  }

  // ---------------------------------------------------------------- queries

  get size(): number {
    return this.tracks.length;
  }

  /** Every track (including sampler sounds; filter on isSample). Do not mutate. */
  allTracks(): readonly Track[] {
    return this.tracks;
  }

  track(id: string): Track | undefined {
    return this.byId.get(String(id));
  }

  /** Finds tracks by fuzzy "artist - title" style text; best match first. */
  findTrack(text: string): Track | undefined {
    const byId = this.byId.get(text.trim());
    if (byId) return byId;
    const hit = this.search({ text, limit: 1, sort: 'relevance', includeSamples: true }).tracks[0];
    return hit ? this.byId.get(hit.id) : undefined;
  }

  search(q: SearchQuery): SearchResult {
    const tokens = q.text ? normalise(q.text).split(/[\s\-–—_,]+/).filter(Boolean) : [];
    const fullText = q.text ? normalise(q.text).trim() : '';
    const dash = q.text ? /^(.*?)\s+[-–—]\s+(.*)$/.exec(q.text) : null;
    const artistPart = dash ? normalise(dash[1]!).trim() : null;
    const titlePart = dash ? normalise(dash[2]!).trim() : null;
    const artist = q.artist ? normalise(q.artist) : null;
    const genre = q.genre ? normalise(q.genre) : null;
    const label = q.label ? normalise(q.label) : null;
    const color = q.color ? normalise(q.color) : null;
    const myTag = q.myTag ? normalise(q.myTag) : null;
    const exactKey = q.key ? camelotCode(parseKey(q.key)) : null;
    const compat = q.compatibleWithKey ? parseKey(q.compatibleWithKey) : null;
    const inPlaylist = q.playlistId ? new Set(this.playlistMembers.get(q.playlistId) ?? []) : null;
    const bpmOk = (bpm: number): boolean => {
      if (q.bpmMin === undefined && q.bpmMax === undefined) return true;
      const lo = q.bpmMin ?? 0;
      const hi = q.bpmMax ?? Infinity;
      const options = q.halfDouble ? [bpm, bpm * 2, bpm / 2] : [bpm];
      return options.some((b) => b >= lo && b <= hi);
    };

    const scored: Array<{ t: Track; s: number }> = [];
    for (const t of this.tracks) {
      if (t.isSample && !q.includeSamples) continue;
      if (!bpmOk(t.bpm)) continue;
      if (exactKey && t.camelot !== exactKey) continue;
      if (compat && harmonicScore(compat, t._key) < 0.85) continue;
      if (q.minRating !== undefined && t.rating < q.minRating) continue;
      if (artist && !normalise(t.artist).includes(artist) && !normalise(t.remixer).includes(artist)) continue;
      if (genre && !normalise(t.genre).includes(genre)) continue;
      if (label && !normalise(t.label).includes(label)) continue;
      if (color && normalise(t.color ?? '') !== color) continue;
      if (myTag && !t.myTags.some((x) => normalise(x) === myTag)) continue;
      if (inPlaylist && !inPlaylist.has(t.id)) continue;
      if (q.addedAfter && (!t.dateAdded || t.dateAdded < q.addedAfter)) continue;
      if (q.addedBefore && (!t.dateAdded || t.dateAdded > q.addedBefore)) continue;
      if (q.yearMin !== undefined && (t.year ?? 0) < q.yearMin) continue;
      if (q.yearMax !== undefined && (t.year ?? 9999) > q.yearMax) continue;
      if (q.playCountMin !== undefined && t.playCount < q.playCountMin) continue;
      if (q.playCountMax !== undefined && t.playCount > q.playCountMax) continue;
      let s = 0;
      if (tokens.length) {
        let ok = true;
        for (const tok of tokens) {
          const i = t._text.indexOf(tok);
          if (i < 0) { ok = false; break; }
          s += i === 0 || t._text[i - 1] === ' ' ? 2 : 1;
        }
        if (!ok) continue;
        const nt = normalise(t.title);
        if (tokens.every((tok) => nt.includes(tok))) s += 3;
        // Exact title matches win: "Glue" or "Bicep - Glue" should rank Glue above "Sunrise Glue".
        if (nt === fullText || (titlePart !== null && nt === titlePart)) s += 8;
        if (artistPart !== null && normalise(t.artist) === artistPart) s += 4;
      }
      scored.push({ t, s });
    }

    const dir = q.descending ? -1 : 1;
    const sort = q.sort ?? (tokens.length ? 'relevance' : 'title');
    const cmpStr = BASE_COLLATOR.compare;
    switch (sort) {
      case 'relevance': scored.sort((a, b) => b.s - a.s || b.t.playCount - a.t.playCount || cmpStr(a.t.title, b.t.title)); break;
      case 'title': scored.sort((a, b) => dir * cmpStr(a.t.title, b.t.title)); break;
      case 'artist': scored.sort((a, b) => dir * (cmpStr(a.t.artist, b.t.artist) || cmpStr(a.t.title, b.t.title))); break;
      case 'bpm': scored.sort((a, b) => dir * (a.t.bpm - b.t.bpm)); break;
      case 'key': scored.sort((a, b) => dir * ((a.t._key ? a.t._key.number * 2 + (a.t._key.letter === 'B' ? 1 : 0) : 99) - (b.t._key ? b.t._key.number * 2 + (b.t._key.letter === 'B' ? 1 : 0) : 99))); break;
      case 'dateAdded': scored.sort((a, b) => dir * cmpStr(a.t.dateAdded ?? '', b.t.dateAdded ?? '')); break;
      case 'rating': scored.sort((a, b) => dir * (a.t.rating - b.t.rating)); break;
      case 'playCount': scored.sort((a, b) => dir * (a.t.playCount - b.t.playCount)); break;
      case 'duration': scored.sort((a, b) => dir * (a.t.durationSec - b.t.durationSec)); break;
      case 'random':
        for (let i = scored.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [scored[i], scored[j]] = [scored[j]!, scored[i]!];
        }
        break;
    }
    const offset = Math.max(0, q.offset ?? 0);
    const limit = Math.min(Math.max(1, q.limit ?? 25), 500);
    return { total: scored.length, tracks: scored.slice(offset, offset + limit).map((x) => toPublic(x.t)) };
  }

  playlists(): PlaylistNode[] {
    const nodes = new Map(this.playlistsFlat.map((p) => [p.id, { ...p, children: p.kind === 'folder' ? [] as PlaylistNode[] : undefined }]));
    const roots: PlaylistNode[] = [];
    for (const n of nodes.values()) {
      const parent = n.parentId ? nodes.get(n.parentId) : undefined;
      if (parent?.children) parent.children.push(n);
      else roots.push(n);
    }
    return roots;
  }

  playlistList(): PlaylistNode[] {
    return this.playlistsFlat.map((p) => ({ ...p }));
  }

  findPlaylist(idOrName: string): PlaylistNode | undefined {
    const exact = this.playlistsFlat.find((p) => p.id === idOrName);
    if (exact) return exact;
    const n = normalise(idOrName);
    return this.playlistsFlat.find((p) => normalise(p.name) === n) ?? this.playlistsFlat.find((p) => normalise(p.name).includes(n));
  }

  playlistTracks(id: string): Track[] {
    return (this.playlistMembers.get(id) ?? []).map((x) => this.byId.get(x)).filter((t): t is Track => !!t);
  }

  playlistsContaining(trackId: string): PlaylistNode[] {
    return this.playlistsFlat.filter((p) => (this.playlistMembers.get(p.id) ?? []).includes(trackId));
  }

  histories(): HistorySession[] {
    return this.historyList.map((h) => ({ ...h }));
  }

  historyTracks(id: string): Track[] {
    if (!this.hasColumns('djmdSongHistory', 'HistoryID', 'ContentID')) return [];
    return this.db
      .all<{ C: unknown }>(`SELECT ContentID AS C FROM djmdSongHistory s WHERE HistoryID = ? AND ${this.notDeleted('s', 'djmdSongHistory')} ORDER BY ${this.col('djmdSongHistory', 'TrackNo', 'rowid')}`, [id])
      .map((r) => this.byId.get(str(r.C)))
      .filter((t): t is Track => !!t);
  }

  /** The most recently played track according to Rekordbox's history. */
  lastPlayed(): { track: Track; session: HistorySession } | null {
    for (const h of this.historyList) {
      const list = this.historyTracks(h.id);
      if (list.length) return { track: list[list.length - 1]!, session: h };
    }
    return null;
  }

  /**
   * When Rekordbox logged the most recent history entry (ms since epoch), or
   * null if unknown. Rekordbox adds a track to history once it has played for
   * its "Playback time" preference (30 s by default), so this is a little after
   * the track actually started.
   */
  lastPlayedAt(): number | null {
    if (!this.hasTable('djmdSongHistory') || !this.cols('djmdSongHistory', ['created_at']).length) return null;
    const lp = this.lastPlayed();
    if (!lp) return null;
    const row = this.db.get<{ T: unknown }>(`SELECT created_at AS T FROM djmdSongHistory s WHERE HistoryID = ? AND ${this.notDeleted('s', 'djmdSongHistory')} ORDER BY TrackNo DESC LIMIT 1`, [lp.session.id]);
    return parseRekordboxTime(row?.T);
  }

  cues(trackId: string): Cue[] {
    if (!this.hasColumns('djmdCue', 'ContentID', 'InMsec')) return [];
    const c = this.cols('djmdCue', ['InMsec', 'OutMsec', 'Kind', 'Comment']);
    const rows = this.db.all(`SELECT ${c.join(',')} FROM djmdCue c WHERE ContentID = ? AND ${this.notDeleted('c', 'djmdCue')} ORDER BY InMsec`, [trackId]);
    return rows.map((r) => {
      const kind = num(r.Kind);
      const out = num(r.OutMsec);
      return {
        kind: kind === 0 ? 'memory' : 'hot',
        slot: kind === 0 ? null : HOT_CUE_SLOTS[kind] ?? null,
        timeMs: num(r.InMsec),
        loopEndMs: out > 0 ? out : null,
        comment: str(r.Comment),
        color: null,
      } satisfies Cue;
    });
  }

  /**
   * Paths of the track's analysis files (.DAT, .EXT and Rekordbox 7's .2EX),
   * or null when it has none or the stored path points outside the analysis folder.
   */
  anlzFiles(trackId: string): { dat: string; ext: string; ex2: string } | null {
    const t = this.byId.get(String(trackId));
    if (!t?.anlzPath) return null;
    const rel = t.anlzPath.replace(/^[\\/]+/, '');
    const share = resolve(this.location.dataDir, 'share');
    const dat = resolve(share, rel);
    // Never follow a stored path outside the analysis folder.
    if (!dat.startsWith(share + sep)) return null;
    return { dat, ext: dat.replace(/\.DAT$/i, '.EXT'), ex2: dat.replace(/\.DAT$/i, '.2EX') };
  }

  /** Beat grid, phrases and waveform from the track's analysis files (if present). */
  async analysis(trackId: string): Promise<AnlzData | null> {
    const files = this.anlzFiles(trackId);
    if (!files) return null;
    const { dat, ext } = files;
    const [d, e] = await Promise.all([fsp.readFile(dat).catch(() => null), fsp.readFile(ext).catch(() => null)]);
    if (!d && !e) return null;
    return parseAnlz(d, e);
  }

  /** Absolute paths of the track's analysis files (.DAT, .EXT, .2EX) that exist on disk. */
  analysisFiles(trackId: string): { dat: string | null; ext: string | null; ex2: string | null } {
    const none = { dat: null, ext: null, ex2: null };
    const t = this.byId.get(trackId);
    if (!t?.anlzPath) return none;
    const share = resolve(this.location.dataDir, 'share');
    const dat = resolve(share, t.anlzPath.replace(/^[\\/]+/, ''));
    if (!dat.startsWith(share + sep)) return none;
    const pick = (p: string): string | null => (existsSync(p) ? p : null);
    return { dat: pick(dat), ext: pick(dat.replace(/\.DAT$/i, '.EXT')), ex2: pick(dat.replace(/\.DAT$/i, '.2EX')) };
  }

  /** Folder that holds the library (master.db and the share folder). */
  get dataDir(): string {
    return this.location.dataDir;
  }

  /** Ranks tracks that mix well after `trackId`. */
  suggestNext(trackId: string, opts: { limit?: number; maxTempoShiftPct?: number; energy?: 'up' | 'down' | 'same'; excludeIds?: string[]; pool?: Track[] } = {}): Suggestion[] {
    const from = this.byId.get(trackId);
    if (!from) return [];
    const maxShift = opts.maxTempoShiftPct ?? 6;
    const exclude = new Set([trackId, ...(opts.excludeIds ?? [])]);
    const out: Suggestion[] = [];
    for (const t of opts.pool ?? this.tracks) {
      if (exclude.has(t.id) || t.isSample || !t.bpm) continue;
      const shift = tempoDistance(from.bpm, t.bpm);
      if (shift > maxShift) continue;
      const move = harmonicMove(from._key, t._key);
      const h = harmonicScore(from._key, t._key);
      if (h === 0) continue;
      let score = h * 0.6 + (1 - shift / maxShift) * 0.3 + (t.rating / 5) * 0.1;
      if (from.genre && t.genre && normalise(from.genre) === normalise(t.genre)) score += 0.05;
      if (opts.energy === 'up') score += t.bpm >= from.bpm ? 0.05 : -0.05;
      if (opts.energy === 'down') score += t.bpm <= from.bpm ? 0.05 : -0.05;
      const reason = [move ? `${move} key move (${from.camelot ?? '?'} → ${t.camelot ?? '?'})` : 'key unknown', `${shift.toFixed(1)}% tempo shift`].join(', ');
      out.push({ track: toPublic(t), score: Math.round(score * 1000) / 1000, keyMove: move, tempoShiftPct: Math.round(shift * 10) / 10, reason });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, Math.min(opts.limit ?? 10, 100));
  }

  /**
   * Builds an ordered set: starts from a seed track and greedily chains the best
   * harmonic/tempo match, steering BPM toward `bpmEnd` if given.
   */
  planSet(opts: { seedId: string; length: number; poolIds?: string[]; bpmEnd?: number; maxTempoShiftPct?: number }): Track[] {
    const seed = this.byId.get(opts.seedId);
    if (!seed) return [];
    const pool = opts.poolIds ? opts.poolIds.map((id) => this.byId.get(id)).filter((t): t is Track => !!t) : this.tracks;
    const set: Track[] = [seed];
    const used = new Set([seed.id]);
    const n = Math.min(Math.max(2, opts.length), 60);
    while (set.length < n) {
      const cur = set[set.length - 1]!;
      const step = set.length / (n - 1);
      const target = opts.bpmEnd ? seed.bpm + (opts.bpmEnd - seed.bpm) * step : null;
      const cands = this.suggestNext(cur.id, { limit: 40, excludeIds: [...used], pool, maxTempoShiftPct: opts.maxTempoShiftPct ?? 6 });
      if (!cands.length) break;
      let best = cands[0]!;
      if (target) {
        let bestScore = -Infinity;
        for (const c of cands) {
          const s = c.score - Math.min(1, Math.abs(c.track.bpm - target) / 10) * 0.4;
          if (s > bestScore) { bestScore = s; best = c; }
        }
      }
      const next = this.byId.get(best.track.id)!;
      set.push(next);
      used.add(next.id);
    }
    return set;
  }

  stats(): LibraryStats {
    const real = this.tracks.filter((t) => !t.isSample);
    const genres = new Map<string, number>();
    for (const t of real) if (t.genre) genres.set(t.genre, (genres.get(t.genre) ?? 0) + 1);
    const bpms = real.map((t) => t.bpm).filter((b) => b > 0).sort((a, b) => a - b);
    return {
      dbPath: this.location.dbPath,
      loadedAt: this.loadedAt.toISOString(),
      loadMs: this.loadMs,
      rekordboxDbVersion: this.dbVersion,
      tracks: real.length,
      playlists: this.playlistsFlat.filter((p) => p.kind === 'playlist').length,
      smartPlaylists: this.playlistsFlat.filter((p) => p.kind === 'smart').length,
      historySessions: this.historyList.length,
      myTags: new Set(real.flatMap((t) => t.myTags)).size,
      totalHours: Math.round(real.reduce((a, t) => a + t.durationSec, 0) / 360) / 10,
      unanalysed: real.filter((t) => !t.analysed).length,
      withoutKey: real.filter((t) => !t.camelot).length,
      topGenres: [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name, count })),
      bpmRange: bpms.length ? { min: bpms[0]!, max: bpms[bpms.length - 1]!, median: bpms[Math.floor(bpms.length / 2)]! } : null,
      includesUncheckpointedChanges: this.walPages > 0,
    };
  }

  /** Library housekeeping report. File checks are optional (they touch the disk). */
  async health(opts: { checkFiles?: boolean; limit?: number } = {}): Promise<{
    missingFiles: PublicTrack[] | null;
    duplicates: Array<{ title: string; artist: string; tracks: PublicTrack[] }>;
    unanalysed: PublicTrack[];
    noKey: PublicTrack[];
    noGenre: number;
    unrated: number;
    neverPlayed: number;
    notInAnyPlaylist: number;
  }> {
    const limit = opts.limit ?? 50;
    const real = this.tracks.filter((t) => !t.isSample);
    const groups = new Map<string, Track[]>();
    for (const t of real) {
      const k = normalise(`${t.artist}|${t.title}`).replace(/\s*\((original mix|extended mix|original)\)\s*/g, '').trim();
      if (!t.title) continue;
      const g = groups.get(k) ?? [];
      g.push(t);
      groups.set(k, g);
    }
    const duplicates = [...groups.values()].filter((g) => g.length > 1).slice(0, limit).map((g) => ({ title: g[0]!.title, artist: g[0]!.artist, tracks: g.map(toPublic) }));
    const inPlaylist = new Set([...this.playlistMembers.values()].flat());
    let missing: PublicTrack[] | null = null;
    if (opts.checkFiles) {
      missing = [];
      const local = real.filter((t) => t.source !== 'streaming');
      // Bounded concurrency: 30k simultaneous stats can exhaust handles on Windows/network drives.
      for (let i = 0; i < local.length && missing.length < limit; i += 64) {
        const batch = local.slice(i, i + 64);
        const oks = await Promise.all(batch.map((t) => (t.path ? fsp.access(t.path).then(() => true, () => false) : Promise.resolve(false))));
        batch.forEach((t, j) => { if (!oks[j] && missing!.length < limit) missing!.push(toPublic(t)); });
      }
    }
    return {
      missingFiles: missing,
      duplicates,
      unanalysed: real.filter((t) => !t.analysed).slice(0, limit).map(toPublic),
      noKey: real.filter((t) => !t.camelot).slice(0, limit).map(toPublic),
      noGenre: real.filter((t) => !t.genre).length,
      unrated: real.filter((t) => !t.rating).length,
      neverPlayed: real.filter((t) => !t.playCount).length,
      notInAnyPlaylist: real.filter((t) => !inPlaylist.has(t.id)).length,
    };
  }

  /** Read-only SQL escape hatch over the raw Rekordbox tables. */
  query(sql: string, params: BindValue[] = [], opts?: { maxRows?: number; timeoutMs?: number }) {
    return this.db.readOnlyQuery(sql, params, opts);
  }

  schema(): Array<{ table: string; columns: string[] }> {
    return this.db.tables().map((table) => ({ table, columns: this.columnsOf(table) }));
  }

  close(): void {
    this.db?.close();
  }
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

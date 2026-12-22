/**
 * RekordboxLibrary: a fast, read-only, in-memory view of a Rekordbox 6/7 library.
 *
 * - Reads master.db (+ any WAL) into memory and decrypts it; never writes.
 * - Denormalises tracks into plain objects once, so searches are microseconds.
 * - Reloads automatically when Rekordbox saves (call `refresh()`; cheap no-op
 *   when nothing changed).
 */
import { existsSync, promises as fsp } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { parseAnlz, type AnlzData } from './anlz.js';
import { readAnlzCues } from './anlzcues.js';
import { EngineClient } from './engine-client.js';
import { fileStamp, normalise, parseRekordboxTime, readSnapshotCache, sameStamp, type FileStamp, type LibrarySnapshot } from './engine.js';
import { camelotCode, harmonicScore, parseKey, type CamelotKey, type HarmonicMove } from './keys.js';
import { analysisRoot, locateDevice, locateLibrary, type LibraryLocation } from './locate.js';
import { explainMissingLibrary, problemText, type FriendlyProblem } from './problems.js';
import { intersect, MixIndex, SearchIndex } from './search-index.js';
import type { BindValue, MemoryDatabase } from './sqlite.js';
import type { SmartFields } from './smartlist.js';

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
  /** Correct words that match nothing to the closest word in the library (default true). */
  fuzzy?: boolean;
}

export interface SearchResult {
  total: number;
  tracks: PublicTrack[];
  /** Words that matched nothing and were read as typos: typed word → word used. */
  corrected?: Record<string, string>;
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

/** One shared collator: String#localeCompare with options builds a new one per call (slow). */
const BASE_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' });

export { normalise, parseRekordboxTime };

export function toPublic(t: Track): PublicTrack {
  const { _key, _text, _smart, anlzPath, isSample, ...rest } = t;
  void _key; void _text; void _smart; void anlzPath; void isSample;
  return rest;
}

export interface OpenOptions {
  /** Path to master.db or its folder. Auto-detected when omitted. */
  path?: string | null;
  /**
   * Folder for the snapshot cache. When the library hasn't changed since the
   * last run, opening reads this instead of decrypting (tens of ms instead of
   * a second). Omit or null to disable. Set RBC_CACHE=off to disable globally.
   */
  cacheDir?: string | null;
  /**
   * Decrypt and index in a worker thread so the caller's thread stays free
   * (falls back to in-process when workers aren't available).
   */
  worker?: boolean;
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

/** What the last load or refresh did (for diagnostics and benchmarks). */
export interface LoadInfo {
  /** 'cache' = read from the snapshot cache; 'full' = decrypted master.db; 'wal' = decrypted only the WAL. */
  mode: 'cache' | 'full' | 'wal';
  ms: number;
  rebuilt: number;
  reused: number;
  removed: number;
  inWorker: boolean;
}

export class RekordboxLibrary {
  private db: MemoryDatabase | null = null;
  private dbStamp: FileStamp | null = null;
  private dbLoading: Promise<MemoryDatabase> | null = null;
  private stampCache!: FileStamp;
  private loadedAt = new Date();
  private loadMs = 0;
  private walPages = 0;
  private dbVersion: string | null = null;
  private engine: EngineClient;
  /** What the last load or refresh did. */
  lastLoad: LoadInfo | null = null;

  tracks: Track[] = [];
  private byId = new Map<string, Track>();
  private playlistsFlat: PlaylistNode[] = [];
  private playlistMembers = new Map<string, string[]>();
  private historyList: HistorySession[] = [];
  private historyMembers = new Map<string, string[]>();
  private historyLastAt = new Map<string, number | null>();
  private cueMap = new Map<string, Cue[]>();
  private hasHistory = false;
  private refreshing: Promise<boolean> | null = null;
  private searchIndex: SearchIndex | null = null;
  private mixIndex: MixIndex | null = null;
  private closed = false;

  private constructor(
    readonly location: LibraryLocation,
    private readonly opts: OpenOptions = {},
  ) {
    const cacheDir = process.env.RBC_CACHE === 'off' ? null : opts.cacheDir ?? null;
    this.engine = new EngineClient({ dbPath: location.dbPath, cacheDir }, { worker: !!opts.worker });
  }

  static async open(opts: OpenOptions = {}): Promise<RekordboxLibrary> {
    const loc = locateLibrary(opts.path);
    if (!loc) throw new LibraryNotFoundError(explainMissingLibrary(opts.path));
    const lib = new RekordboxLibrary(loc, opts);
    await lib.firstLoad();
    return lib;
  }

  /** Opens a library from an explicit master.db path (tests, tools). */
  static async openFile(dbPath: string, dataDir?: string, opts: Omit<OpenOptions, 'path'> = {}): Promise<RekordboxLibrary> {
    const lib = new RekordboxLibrary(locateDevice(dbPath) ?? { dbPath, dataDir: dataDir ?? join(dbPath, '..'), source: 'override' }, opts);
    await lib.firstLoad();
    return lib;
  }

  private currentStamp(): Promise<FileStamp> {
    return fileStamp(this.location.dbPath);
  }

  /** First load: use the snapshot cache when it matches the files on disk. */
  private async firstLoad(): Promise<void> {
    const cacheDir = this.engine.cacheDir;
    if (cacheDir) {
      const t0 = performance.now();
      const stamp = await this.currentStamp();
      const cached = await readSnapshotCache(cacheDir, this.location.dbPath, stamp);
      if (cached) {
        this.apply(cached);
        this.engine.seed(cached);
        this.loadMs = Math.round(performance.now() - t0);
        this.lastLoad = { mode: 'cache', ms: this.loadMs, rebuilt: 0, reused: cached.tracks.length, removed: 0, inWorker: false };
        return;
      }
    }
    await this.load();
  }

  private async load(): Promise<void> {
    const t0 = performance.now();
    const { snapshot, stats, inWorker, db } = await this.engine.build(this.byId, this.stampCache ?? null);
    if (this.closed) {
      db?.close();
      return;
    }
    this.apply(snapshot);
    if (db) {
      this.db?.close();
      this.db = db;
      this.dbStamp = snapshot.stamp;
    }
    this.loadMs = Math.round(performance.now() - t0);
    this.lastLoad = { mode: stats.walOnly ? 'wal' : 'full', ms: this.loadMs, rebuilt: stats.rebuilt, reused: stats.reused, removed: stats.removed, inWorker };
  }

  /** Swaps in a new snapshot (all at once, so readers never see a half-updated library). */
  private apply(s: LibrarySnapshot): void {
    this.tracks = s.tracks;
    this.byId = new Map(s.tracks.map((t) => [t.id, t]));
    this.playlistsFlat = s.playlists;
    this.playlistMembers = new Map(s.playlistMembers);
    this.historyList = s.histories;
    this.historyMembers = new Map(s.historyMembers);
    this.historyLastAt = new Map(s.historyLastAt);
    this.cueMap = new Map(s.cues);
    this.hasHistory = s.hasHistory;
    this.dbVersion = s.dbVersion;
    this.walPages = s.walPages;
    this.stampCache = s.stamp;
    this.loadedAt = new Date();
    this.searchIndex = null;
    this.mixIndex = null;
  }

  /**
   * Reloads if Rekordbox changed the library since the last load.
   * Returns true when a reload happened. Safe to call often.
   *
   * Only what changed is redone: while Rekordbox is running just the WAL is
   * decrypted, and unchanged tracks are kept as they are.
   */
  async refresh(): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const now = await this.currentStamp();
        if (sameStamp(now, this.stampCache)) return false;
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

  /**
   * Makes sure the raw SQLite database is open, for query() and schema().
   * Track data never needs this; it is only loaded on demand.
   */
  async ready(): Promise<void> {
    await this.database();
  }

  private async database(): Promise<MemoryDatabase> {
    if (this.db && sameStamp(this.dbStamp, this.stampCache)) return this.db;
    if (!this.dbLoading) {
      const want = this.stampCache;
      this.dbLoading = this.engine
        .openDatabase(this.location.dbPath)
        .then((db) => {
          this.db?.close();
          this.db = db;
          this.dbStamp = want;
          return db;
        })
        .finally(() => {
          this.dbLoading = null;
        });
    }
    return this.dbLoading;
  }

  /** Resolves once background work started by the last load (saving the startup cache) has finished. */
  whenIdle(): Promise<void> {
    return this.engine.idle();
  }

  private requireDb(): MemoryDatabase {
    if (!this.db) throw new Error('The raw library database is not open yet: call `await library.ready()` first.');
    // Stale after a refresh done elsewhere (worker or cache): reopen in the background.
    if (!sameStamp(this.dbStamp, this.stampCache)) void this.database().catch(() => {});
    return this.db;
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
    const find = (q: string) => this.search({ text: q, limit: 1, sort: 'relevance', includeSamples: true }).tracks[0];
    // People (and AI models) also say "Glue by Bicep".
    const words = text.trim().split(/\s+/);
    const by = words.findIndex((w, i) => i > 0 && i < words.length - 1 && w.toLowerCase() === 'by');
    const title = words.slice(0, by).join(' ').replace(/["“”]/g, '');
    const hit = find(text) ?? (by > 0 ? find(`${words.slice(by + 1).join(' ')} - ${title}`) : undefined);
    return hit ? this.byId.get(hit.id) : undefined;
  }

  private index(): SearchIndex {
    return (this.searchIndex ??= new SearchIndex(this.tracks));
  }

  private mix(): MixIndex {
    return (this.mixIndex ??= new MixIndex(this.tracks));
  }

  /** Builds the search and mix indexes now instead of on first use (e.g. while idle after a load). */
  warmIndexes(): void {
    this.index();
    this.mix();
  }

  search(q: SearchQuery): SearchResult {
    const tokens = q.text ? normalise(q.text).split(/[\s\-–—_,]+/).filter(Boolean) : [];
    let fullText = q.text ? normalise(q.text).trim() : '';
    const dash = q.text ? /^(.*?)\s+[-–—]\s+(.*)$/.exec(q.text) : null;
    let artistPart = dash ? normalise(dash[1]!).trim() : null;
    let titlePart = dash ? normalise(dash[2]!).trim() : null;
    const artist = q.artist ? normalise(q.artist) : null;
    const genre = q.genre ? normalise(q.genre) : null;
    const label = q.label ? normalise(q.label) : null;
    const color = q.color ? normalise(q.color) : null;
    const myTag = q.myTag ? normalise(q.myTag) : null;
    const exactKey = q.key ? camelotCode(parseKey(q.key)) : null;
    const compat = q.compatibleWithKey ? parseKey(q.compatibleWithKey) : null;
    const inPlaylist = q.playlistId ? new Set(this.playlistMembers.get(q.playlistId) ?? []) : null;
    const anyBpm = q.bpmMin === undefined && q.bpmMax === undefined;
    const lo = q.bpmMin ?? 0;
    const hi = q.bpmMax ?? Infinity;
    const bpmOk = (bpm: number): boolean =>
      anyBpm || (bpm >= lo && bpm <= hi) || (!!q.halfDouble && ((bpm * 2 >= lo && bpm * 2 <= hi) || (bpm / 2 >= lo && bpm / 2 <= hi)));
    // Harmonic filter: decide once per key instead of once per track.
    const compatByCode = new Map<string | null, boolean>();
    const compatOk = (t: Track): boolean => {
      let ok = compatByCode.get(t.camelot);
      if (ok === undefined) compatByCode.set(t.camelot, (ok = harmonicScore(compat, t._key) >= 0.85));
      return ok;
    };

    const ix = this.index();
    // Only tracks containing every word can match: intersect the word index.
    // A word that matches nothing is treated as a typo and corrected (unless fuzzy: false).
    let candidates: Uint32Array | null = null;
    const corrected: Record<string, string> = {};
    const scoreTokens = [...tokens];
    for (let k = 0; k < tokens.length; k++) {
      const m = ix.match(tokens[k]!, q.fuzzy !== false);
      if (m.correctedTo) {
        corrected[tokens[k]!] = m.correctedTo;
        scoreTokens[k] = m.correctedTo;
      }
      candidates = candidates ? intersect(candidates, m.hits) : m.hits;
      if (!candidates.length) break;
    }
    for (const [typed, fixed] of Object.entries(corrected)) {
      const fix = (x: string) => x.split(' ').map((w) => (w === typed ? fixed : w)).join(' ');
      fullText = fix(fullText);
      if (artistPart !== null) artistPart = fix(artistPart);
      if (titlePart !== null) titlePart = fix(titlePart);
    }

    const scored: Array<{ t: Track; s: number }> = [];
    const n = candidates ? candidates.length : this.tracks.length;
    for (let c = 0; c < n; c++) {
      const i = candidates ? candidates[c]! : c;
      const t = this.tracks[i]!;
      if (t.isSample && !q.includeSamples) continue;
      if (!bpmOk(t.bpm)) continue;
      if (exactKey && t.camelot !== exactKey) continue;
      if (compat && !compatOk(t)) continue;
      if (q.minRating !== undefined && t.rating < q.minRating) continue;
      if (artist && !ix.artist[i]!.includes(artist) && !ix.remixer[i]!.includes(artist)) continue;
      if (genre && !ix.genre[i]!.includes(genre)) continue;
      if (label && !ix.label[i]!.includes(label)) continue;
      if (color && ix.color[i] !== color) continue;
      if (myTag && !ix.tags[i]!.some((x) => x === myTag)) continue;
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
        for (const tok of scoreTokens) {
          const at = t._text.indexOf(tok);
          if (at < 0) { ok = false; break; }
          s += at === 0 || t._text[at - 1] === ' ' ? 2 : 1;
        }
        if (!ok) continue;
        const nt = ix.title[i]!;
        if (scoreTokens.every((tok) => nt.includes(tok))) s += 3;
        // Exact title matches win: "Glue" or "Bicep - Glue" should rank Glue above "Sunrise Glue".
        if (nt === fullText || (titlePart !== null && nt === titlePart)) s += 8;
        if (artistPart !== null && ix.artist[i] === artistPart) s += 4;
      }
      scored.push({ t, s });
    }

    const dir = q.descending ? -1 : 1;
    const sort = q.sort ?? (tokens.length ? 'relevance' : 'title');
    const cmpStr = BASE_COLLATOR.compare;
    const keyRank = (t: Track) => (t._key ? t._key.number * 2 + (t._key.letter === 'B' ? 1 : 0) : 99);
    type S = { t: Track; s: number };
    const cmp: ((a: S, b: S) => number) | null =
      sort === 'relevance' ? (a, b) => b.s - a.s || b.t.playCount - a.t.playCount || cmpStr(a.t.title, b.t.title)
      : sort === 'title' ? (a, b) => dir * cmpStr(a.t.title, b.t.title)
      : sort === 'artist' ? (a, b) => dir * (cmpStr(a.t.artist, b.t.artist) || cmpStr(a.t.title, b.t.title))
      : sort === 'bpm' ? (a, b) => dir * (a.t.bpm - b.t.bpm)
      : sort === 'key' ? (a, b) => dir * (keyRank(a.t) - keyRank(b.t))
      : sort === 'dateAdded' ? (a, b) => dir * cmpStr(a.t.dateAdded ?? '', b.t.dateAdded ?? '')
      : sort === 'rating' ? (a, b) => dir * (a.t.rating - b.t.rating)
      : sort === 'playCount' ? (a, b) => dir * (a.t.playCount - b.t.playCount)
      : sort === 'duration' ? (a, b) => dir * (a.t.durationSec - b.t.durationSec)
      : null;
    const offset = Math.max(0, q.offset ?? 0);
    const limit = Math.min(Math.max(1, q.limit ?? 25), 500);
    let page: S[];
    if (cmp) {
      // Only the requested page is needed: keep the best offset+limit instead of sorting everything.
      page = topK(scored, cmp, offset + limit).slice(offset);
    } else {
      for (let i = scored.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [scored[i], scored[j]] = [scored[j]!, scored[i]!];
      }
      page = scored.slice(offset, offset + limit);
    }
    const out: SearchResult = { total: scored.length, tracks: page.map((x) => toPublic(x.t)) };
    if (Object.keys(corrected).length) out.corrected = corrected;
    return out;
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
    return (this.historyMembers.get(id) ?? []).map((x) => this.byId.get(x)).filter((t): t is Track => !!t);
  }

  /**
   * When Rekordbox logged each track of a session (ms since epoch), in the same
   * order as historyTracks(). Null where the library has no time. Sessions
   * imported from a USB stick often carry the import time on every row, so check
   * the gaps make sense before trusting them (see buildTracklist).
   */
  async historyPlayTimes(id: string): Promise<Array<number | null>> {
    const count = this.historyTracks(id).length;
    await this.ready();
    try {
      const { rows } = this.query('SELECT ContentID AS C, created_at AS T FROM djmdSongHistory WHERE HistoryID = ? AND COALESCE(rb_local_deleted, 0) = 0 ORDER BY TrackNo', [id], { maxRows: 5000 });
      const times = rows.filter(([content]) => this.byId.has(String(content))).map(([, at]) => parseRekordboxTime(at));
      if (times.length === count) return times;
    } catch {
      // Older layouts without these columns: no times.
    }
    return new Array<null>(count).fill(null);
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
    if (!this.hasHistory) return null;
    const lp = this.lastPlayed();
    if (!lp) return null;
    return this.historyLastAt.get(lp.session.id) ?? null;
  }

  cues(trackId: string): Cue[] {
    return (this.cueMap.get(trackId) ?? []).map((c) => ({ ...c }));
  }

  /** True when this is a USB stick or SD card exported for CDJs. It can be read, never changed. */
  get isDevice(): boolean {
    return !!this.location.device;
  }

  /**
   * On a USB stick, cues are stored only in each track's analysis file. Reading
   * them all up front would take minutes on a slow stick, so call this for the
   * tracks you need before `cues()`. Does nothing for a normal library.
   */
  async loadCues(trackIds: string[]): Promise<void> {
    if (!this.isDevice) return;
    for (const id of trackIds) {
      const files = this.cueMap.has(id) ? null : this.anlzFiles(id);
      if (!files) continue;
      const read = async (p: string) => {
        const buf = await fsp.readFile(p).catch(() => null);
        try {
          return buf && readAnlzCues(buf);
        } catch {
          return null; // damaged analysis file
        }
      };
      const found = (await read(files.ext)) ?? (await read(files.dat)) ?? [];
      this.cueMap.set(
        id,
        found.map((c) => ({ kind: c.hotCue ? 'hot' : 'memory', slot: c.hotCue ? String.fromCharCode(64 + c.hotCue) : null, timeMs: c.timeMs, loopEndMs: c.loopEndMs, comment: c.comment, color: null })),
      );
    }
  }

  /**
   * Paths of the track's analysis files (.DAT, .EXT and Rekordbox 7's .2EX),
   * or null when it has none or the stored path points outside the analysis folder.
   */
  anlzFiles(trackId: string): { dat: string; ext: string; ex2: string } | null {
    const t = this.byId.get(String(trackId));
    if (!t?.anlzPath) return null;
    const rel = t.anlzPath.replace(/^[\\/]+/, '');
    const share = resolve(analysisRoot(this.location));
    const dat = resolve(share, rel);
    // Never follow a stored path outside the analysis folder.
    if (!dat.startsWith(share + sep)) return null;
    return { dat, ext: dat.replace(/\.DAT$/i, '.EXT'), ex2: dat.replace(/\.DAT$/i, '.2EX') };
  }

  /** Beat grid, phrases and waveform from the track's analysis files (if present). */
  async analysis(trackId: string): Promise<AnlzData | null> {
    const files = this.anlzFiles(trackId);
    if (!files) return null;
    await this.loadCues([trackId]);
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
    const share = resolve(analysisRoot(this.location));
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
    const pool = opts.pool && opts.pool !== this.tracks ? poolSet(opts.pool) : null;
    const limit = Math.min(opts.limit ?? 10, 100);
    const out: Suggestion[] = [];
    for (const n of this.mix().neighbours(from, maxShift, opts.energy)) {
      if (exclude.has(n.t.id) || (pool && !pool.has(n.t.id))) continue;
      const reason = [n.move ? `${n.move} key move (${from.camelot ?? '?'} → ${n.t.camelot ?? '?'})` : 'key unknown', `${n.shift.toFixed(1)}% tempo shift`].join(', ');
      out.push({ track: toPublic(n.t), score: n.score, keyMove: n.move, tempoShiftPct: Math.round(n.shift * 10) / 10, reason });
      if (out.length >= limit) break;
    }
    return out;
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
      const k = normalise(`${t.artist}|${t.title}`).replace(/\s+/g, ' ').replace(/ ?\((original mix|extended mix|original)\) ?/g, '').trim();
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
    return this.requireDb().readOnlyQuery(sql, params, opts);
  }

  schema(): Array<{ table: string; columns: string[] }> {
    const db = this.requireDb();
    return db.tables().map((table) => ({ table, columns: db.columns(table) }));
  }

  close(): void {
    this.closed = true;
    this.db?.close();
    this.db = null;
    this.engine.close();
  }
}

const POOL_SETS = new WeakMap<readonly Track[], Set<string>>();
/** Ids in a caller's track pool, remembered per array (planSet passes the same pool many times). */
function poolSet(pool: readonly Track[]): Set<string> {
  let set = POOL_SETS.get(pool);
  if (!set) POOL_SETS.set(pool, (set = new Set(pool.map((t) => t.id))));
  return set;
}

/**
 * The first k items of `items` as a stable sort by `cmp` would order them,
 * without sorting everything (k is a page, items can be the whole library).
 */
export function topK<T>(items: readonly T[], cmp: (a: T, b: T) => number, k: number): T[] {
  if (items.length <= k * 4) return [...items].sort(cmp).slice(0, k);
  const best: T[] = [];
  for (const x of items) {
    if (best.length === k && cmp(x, best[k - 1]!) >= 0) continue; // not better than the worst kept (ties keep the earlier item)
    // insert after any equal items, like a stable sort
    let lo = 0;
    let hi = best.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cmp(x, best[mid]!) < 0) hi = mid;
      else lo = mid + 1;
    }
    best.splice(lo, 0, x);
    if (best.length > k) best.pop();
  }
  return best;
}

/**
 * Sample library generator: builds a realistic, fully made-up Rekordbox
 * library (encrypted exactly like the real thing) so contributors can develop
 * and test without a real Rekordbox install or anyone's private music data.
 *
 * Starts from a template library (any decrypted Rekordbox 6/7 image, such as
 * the test fixture) to get the real schema, empties it, and fills it with
 * coherent data: genre-appropriate tempos and keys, energy tags, playlists in
 * folders, gig history that mixes harmonically, hot cues and a few deliberate
 * problems (duplicates, unanalysed tracks, missing files) for the cleanup tools.
 */
import { randomBytes } from 'node:crypto';
import { kindToHotCue, type AnlzCue } from './anlzcues.js';
import { buildSampleAnalysis } from './sample-anlz.js';
import { decryptDatabase, encryptDatabase } from './sqlcipher.js';
import { MemoryDatabase, type BindValue } from './sqlite.js';

export interface SampleLibraryOptions {
  /** Number of tracks (default 1,500). */
  tracks?: number;
  /** Seed for the random generator; same seed, same library (default 7). */
  seed?: number;
  /** Number of past gigs in the history (default 12). */
  gigs?: number;
  /** Folder that track file paths point into (default /Users/dj/Music/Sample Library). */
  musicDir?: string;
  /**
   * Date the library should look current on: gigs end two weeks before it and
   * tracks were added up to it. Without it, dates are fixed so the same seed
   * always gives the same library.
   */
  today?: Date;
  /** Also make analysis files (beat grid, phrases, waveforms) for every analysed track. */
  analysis?: boolean;
}

/** A file that belongs next to master.db; `path` is relative to the library folder, with forward slashes. */
export interface SampleFile {
  path: string;
  data: Buffer;
}

export interface SampleLibraryResult {
  /** Encrypted master.db bytes, ready to write to disk. */
  bytes: Buffer;
  stats: { tracks: number; playlists: number; gigs: number; cues: number };
  /** Analysis files (only with `analysis`). */
  files: SampleFile[];
  /** Where the library says each track's music file is. */
  musicFiles: string[];
}

const CAMELOT_KEYS = [
  // [Rekordbox ScaleName, camelot number, minor?]
  ['Abm', 1, true], ['B', 1, false], ['Ebm', 2, true], ['F#', 2, false], ['Bbm', 3, true], ['Db', 3, false],
  ['Fm', 4, true], ['Ab', 4, false], ['Cm', 5, true], ['Eb', 5, false], ['Gm', 6, true], ['Bb', 6, false],
  ['Dm', 7, true], ['F', 7, false], ['Am', 8, true], ['C', 8, false], ['Em', 9, true], ['G', 9, false],
  ['Bm', 10, true], ['D', 10, false], ['F#m', 11, true], ['A', 11, false], ['Dbm', 12, true], ['E', 12, false],
] as const;

interface GenreSpec {
  name: string;
  bpm: [number, number];
  energy: [number, number];
  minorBias: number;
  weight: number;
  /** Typical bass and high-frequency share, 0–1, for the made-up waveforms */
  sound: [number, number];
}

const GENRES: GenreSpec[] = [
  { name: 'Deep House', bpm: [118, 124], energy: [3, 6], minorBias: 0.7, weight: 14, sound: [0.75, 0.35] },
  { name: 'House', bpm: [120, 126], energy: [4, 7], minorBias: 0.55, weight: 18, sound: [0.75, 0.5] },
  { name: 'Tech House', bpm: [124, 128], energy: [5, 8], minorBias: 0.75, weight: 16, sound: [0.9, 0.55] },
  { name: 'Melodic Techno', bpm: [120, 126], energy: [5, 8], minorBias: 0.9, weight: 10, sound: [0.7, 0.6] },
  { name: 'Techno', bpm: [128, 138], energy: [6, 10], minorBias: 0.85, weight: 12, sound: [0.95, 0.5] },
  { name: 'Disco', bpm: [110, 122], energy: [4, 7], minorBias: 0.3, weight: 8, sound: [0.55, 0.75] },
  { name: 'Nu Disco', bpm: [112, 122], energy: [4, 7], minorBias: 0.4, weight: 6, sound: [0.6, 0.7] },
  { name: 'Afro House', bpm: [118, 124], energy: [4, 7], minorBias: 0.7, weight: 7, sound: [0.7, 0.65] },
  { name: 'UK Garage', bpm: [130, 136], energy: [5, 8], minorBias: 0.6, weight: 5, sound: [0.8, 0.7] },
  { name: 'Drum & Bass', bpm: [170, 176], energy: [7, 10], minorBias: 0.8, weight: 6, sound: [0.85, 0.85] },
  { name: 'Downtempo', bpm: [90, 110], energy: [1, 4], minorBias: 0.6, weight: 5, sound: [0.5, 0.3] },
];

// Made-up names only: the sample library must never look like real people's music.
const ARTIST_A = ['Velvet', 'Neon', 'Saffron', 'Lunar', 'Copper', 'Midnight', 'Paper', 'Static', 'Golden', 'Hollow', 'Cobalt', 'Silk', 'Ember', 'Glass', 'Orbit', 'Tidal', 'Marble', 'Echo', 'Atlas', 'Cinder'];
const ARTIST_B = ['Harbour', 'Collective', 'Theory', 'Sisters', 'Machines', 'Society', 'Avenue', 'Kids', 'Signal', 'Rooms', 'Garden', 'Motel', 'Parade', 'Assembly', 'Ritual', 'Club', 'Circuit', 'Bloom', 'Atlas', 'Unit'];
const WORDS = ['Night', 'Sunrise', 'Drift', 'Pulse', 'Mirage', 'Velvet', 'Ocean', 'Fever', 'Heat', 'Shine', 'Glow', 'Afterglow', 'Mosaic', 'Gravity', 'Horizon', 'Static', 'Lanterns', 'Overtime', 'Satellite', 'Bloom', 'Monsoon', 'Paradise', 'Rhythm', 'Ritual', 'Echoes', 'Daydream', 'Voltage', 'Prism', 'Undertow', 'Fireflies'];
const MIXES = ['Original Mix', 'Extended Mix', 'Club Mix', 'Dub', 'Instrumental', 'Remix', 'Edit'];
const LABELS = ['Sample Recordings', 'Night Shift Music', 'Low Tide', 'Paper Planes', 'Warehouse Tapes', 'Slow Burn', 'Blue Hour', 'Analogue Hearts'];
const MY_TAGS = ['Warm up', 'Peak time', 'Closer', 'Vocal', 'Instrumental', 'Big room', 'Groovy', 'Dark'];
const COLORS = ['Pink', 'Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple'];
const VENUES = ['Basement', 'Rooftop', 'Warehouse', 'Beach Bar', 'Club Night', 'Wedding', 'Radio Show', 'Festival Tent'];

/** Small, fast, seedable PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Gen {
  id: number;
  title: string;
  artistId: number;
  genreId: number;
  keyIdx: number;
  bpm: number;
  energy: number;
  lengthSec: number;
}

const STAMP = '2024-01-01 00:00:00.000 +00:00';

/**
 * Builds a sample library from a template. `template` is an encrypted
 * Rekordbox master.db (e.g. packages/core/test/fixtures/small/master.db) or a
 * plain SQLite image of one; only its schema is used.
 */
export async function buildSampleLibrary(template: Buffer, opts: SampleLibraryOptions = {}): Promise<SampleLibraryResult> {
  const nTracks = Math.max(50, Math.floor(opts.tracks ?? 1500));
  const nGigs = Math.max(0, Math.floor(opts.gigs ?? 12));
  let musicDir = opts.musicDir ?? '/Users/dj/Music/Sample Library';
  while (/[\\/]$/.test(musicDir)) musicDir = musicDir.slice(0, -1);
  const r = rng(opts.seed ?? 7);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const between = (a: number, b: number): number => a + r() * (b - a);
  const int = (a: number, b: number): number => Math.floor(between(a, b + 1));

  // Analysis files draw from their own generator, so asking for them doesn't change the library.
  const ar = rng((opts.seed ?? 7) ^ 0x5eed);
  const files: SampleFile[] = [];
  const musicFiles: string[] = [];
  const today = opts.today ? Date.UTC(opts.today.getUTCFullYear(), opts.today.getUTCMonth(), opts.today.getUTCDate()) : null;

  const plainTemplate = template.toString('latin1', 0, 15) === 'SQLite format 3';
  const dec = plainTemplate ? { bytes: new Uint8Array(template), fileFormat: [1, 1] as [number, number] } : decryptDatabase(template);
  const db = await MemoryDatabase.fromBytes(dec.bytes, { writable: true });
  try {
    const tables = new Set(db.tables());
    const colsCache = new Map<string, Set<string>>();
    const cols = (t: string): Set<string> => {
      let c = colsCache.get(t);
      if (!c) colsCache.set(t, (c = new Set(db.columns(t))));
      return c;
    };
    /** Inserts a row, keeping only columns this schema has and filling timestamps. */
    const insert = (table: string, row: Record<string, BindValue>): void => {
      if (!tables.has(table)) return;
      const have = cols(table);
      const full: Record<string, BindValue> = { ...row };
      if (have.has('created_at') && !('created_at' in full)) full.created_at = STAMP;
      if (have.has('updated_at') && !('updated_at' in full)) full.updated_at = STAMP;
      if (have.has('UUID') && !('UUID' in full)) full.UUID = `${table}-${String(row.ID)}`;
      if (have.has('rb_local_deleted') && !('rb_local_deleted' in full)) full.rb_local_deleted = 0;
      const keys = Object.keys(full).filter((k) => have.has(k));
      db.run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map((k) => full[k]!));
    };

    const wipe = ['djmdContent', 'djmdArtist', 'djmdAlbum', 'djmdGenre', 'djmdKey', 'djmdLabel', 'djmdColor', 'djmdPlaylist', 'djmdSongPlaylist', 'djmdHistory', 'djmdSongHistory', 'djmdCue', 'djmdMyTag', 'djmdSongMyTag'];
    db.exec('BEGIN');
    for (const t of wipe) if (tables.has(t)) db.run(`DELETE FROM ${t}`);

    CAMELOT_KEYS.forEach(([name], i) => insert('djmdKey', { ID: String(i + 1), ScaleName: name, Seq: i + 1 }));
    GENRES.forEach((g, i) => insert('djmdGenre', { ID: String(i + 1), Name: g.name }));
    LABELS.forEach((l, i) => insert('djmdLabel', { ID: String(i + 1), Name: l }));
    COLORS.forEach((c, i) => insert('djmdColor', { ID: String(i + 1), ColorCode: i + 1, SortKey: i + 1, Commnt: c }));
    MY_TAGS.forEach((t, i) => insert('djmdMyTag', { ID: String(i + 1), Seq: i + 1, Name: t, Attribute: 0, ParentID: 'root' }));
    const nArtists = Math.max(20, Math.round(nTracks / 8));
    const artistNames = new Set<string>();
    while (artistNames.size < nArtists) {
      const name = r() < 0.6 ? `${pick(ARTIST_A)} ${pick(ARTIST_B)}` : `DJ ${pick(ARTIST_A)}${r() < 0.5 ? ' & ' + pick(ARTIST_A) : ''}`;
      artistNames.add(artistNames.has(name) ? `${name} ${artistNames.size}` : name);
    }
    [...artistNames].forEach((a, i) => insert('djmdArtist', { ID: String(i + 1), Name: a }));

    // Tracks
    const totalWeight = GENRES.reduce((s, g) => s + g.weight, 0);
    const pickGenre = (): number => {
      let x = r() * totalWeight;
      for (let i = 0; i < GENRES.length; i++) if ((x -= GENRES[i]!.weight) < 0) return i;
      return 0;
    };
    const gens: Gen[] = [];
    let cueCount = 0;
    for (let i = 1; i <= nTracks; i++) {
      const gi = pickGenre();
      const g = GENRES[gi]!;
      const minor = r() < g.minorBias;
      const keyIdx = int(0, 11) * 2 + (minor ? 0 : 1);
      const bpm = Math.round(between(g.bpm[0], g.bpm[1]) * 2) / 2;
      const energy = Math.min(10, Math.max(1, Math.round(between(g.energy[0], g.energy[1]))));
      const title = `${pick(WORDS)}${r() < 0.5 ? ' ' + pick(WORDS) : ''} (${pick(MIXES)})`;
      const lengthSec = g.name === 'Drum & Bass' || g.name === 'Downtempo' ? int(180, 330) : int(300, 480);
      const t: Gen = { id: i, title, artistId: int(1, nArtists), genreId: gi + 1, keyIdx, bpm, energy, lengthSec };
      gens.push(t);
      const analysed = i % 97 !== 0; // a few unanalysed tracks
      const tags: number[] = [];
      if (energy <= 4) tags.push(1);
      if (energy >= 8) tags.push(2);
      if (r() < 0.08) tags.push(3);
      if (r() < 0.25) tags.push(r() < 0.5 ? 4 : 5);
      if (r() < 0.1) tags.push(int(6, 8));
      const year = int(2008, 2026);
      let added = `${int(2019, 2026)}-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`;
      if (today !== null) {
        // The last 40 tracks are "New this month"; the rest go back about six years.
        const fresh = i > nTracks - 40;
        added = new Date(today - (fresh ? int(0, 27) : 28 + Math.floor(r() * 2200)) * 86400_000).toISOString().slice(0, 10);
      }
      const anlzPath = analysed ? `/PIONEER/USBANLZ/${(i % 256).toString(16).padStart(3, '0')}/${i.toString(16).padStart(8, '0')}/ANLZ0000.DAT` : '';
      insert('djmdContent', {
        ID: String(i),
        Title: title,
        ArtistID: String(t.artistId),
        GenreID: String(t.genreId),
        KeyID: String(keyIdx + 1),
        LabelID: String(int(1, LABELS.length)),
        BPM: Math.round(bpm * 100),
        Length: lengthSec,
        Rating: r() < 0.5 ? 0 : int(1, 5),
        ColorID: r() < 0.3 ? String(int(1, COLORS.length)) : '0',
        DJPlayCount: Math.floor(Math.pow(r(), 3) * 40),
        // Mixed In Key style energy in the comment for about half the tracks
        Commnt: r() < 0.5 ? `Energy ${energy}` : '',
        FolderPath: (musicFiles[i - 1] = `${musicDir}/${g.name}/${String(i).padStart(5, '0')}.${r() < 0.8 ? 'mp3' : 'aiff'}`),
        FileNameL: `${String(i).padStart(5, '0')}.mp3`,
        FileType: r() < 0.8 ? 1 : 12,
        BitRate: 320,
        SampleRate: 44100,
        StockDate: added,
        DateCreated: added,
        ReleaseYear: year,
        Analysed: analysed ? 105 : 0,
        AnalysisDataPath: anlzPath,
      });
      tags.forEach((tag, n) => insert('djmdSongMyTag', { ID: `mt${i}-${n}`, MyTagID: String(tag), ContentID: String(i), TrackNo: n + 1 }));
      const anlzCues: AnlzCue[] = [];
      if (analysed && r() < 0.6) {
        const beatMs = 60000 / bpm;
        const bar = beatMs * 4;
        const cues: [number, number, string][] = [
          [0, 0, ''], // memory cue at the start
          [1, Math.round(bar * 16), 'Intro end'],
          [2, Math.round(bar * 32), 'Drop'],
          [3, Math.round(bar * 64), 'Breakdown'],
        ];
        for (const [kind, ms, comment] of cues) {
          insert('djmdCue', { ID: `q${i}-${kind}`, ContentID: String(i), InMsec: ms, OutMsec: -1, Kind: kind, Comment: comment, ColorTableIndex: kind ? kind + 1 : 0 });
          anlzCues.push({ hotCue: kindToHotCue(kind), timeMs: ms, loopEndMs: null, comment, colorCode: 0, rgb: [0, 0, 0] });
          cueCount++;
        }
      }
      if (opts.analysis && analysed) {
        const vary = (x: number): number => Math.min(1, Math.max(0.05, x + (ar() - 0.5) * 0.3));
        const a = buildSampleAnalysis({ bpm, lengthSec, energy, bass: vary(g.sound[0]), highs: vary(g.sound[1]), cues: anlzCues, random: ar });
        const base = `share${anlzPath.replace(/DAT$/, '')}`;
        files.push({ path: `${base}DAT`, data: a.dat }, { path: `${base}EXT`, data: a.ext }, { path: `${base}2EX`, data: a.ex2 });
      }
    }
    // Deliberate problems for the cleanup / health tools
    const dupOf = gens[2]!;
    insert('djmdContent', { ID: String(nTracks + 1), Title: dupOf.title, ArtistID: String(dupOf.artistId), GenreID: String(dupOf.genreId), KeyID: String(dupOf.keyIdx + 1), BPM: Math.round(dupOf.bpm * 100), Length: dupOf.lengthSec, FolderPath: `${musicDir}/Downloads/duplicate-copy.mp3`, StockDate: today !== null ? new Date(today - 200 * 86400_000).toISOString().slice(0, 10) : '2025-06-01', Analysed: 105 });
    musicFiles.push(`${musicDir}/Downloads/duplicate-copy.mp3`);
    insert('djmdContent', { ID: String(nTracks + 2), Title: 'Deleted Ghost', ArtistID: '1', BPM: 12400, Length: 300, FolderPath: `${musicDir}/ghost.mp3`, rb_local_deleted: 1 });

    // Playlists: a Genres folder, crates, a Gigs folder filled from history
    let pid = 100;
    let seq = 0;
    let spid = 0;
    let playlists = 0;
    const playlist = (name: string, parent: string, members: number[], attribute = 0): string => {
      const id = String(++pid);
      insert('djmdPlaylist', { ID: id, Seq: ++seq, Name: name, Attribute: attribute, ParentID: parent });
      members.forEach((m, n) => insert('djmdSongPlaylist', { ID: `sp${++spid}`, PlaylistID: id, ContentID: String(m), TrackNo: n + 1 }));
      if (attribute === 0) playlists++;
      return id;
    };
    const genresFolder = playlist('Genres', 'root', [], 1);
    GENRES.forEach((g, gi) => playlist(g.name, genresFolder, gens.filter((t) => t.genreId === gi + 1).slice(0, 150).map((t) => t.id)));
    const crates = playlist('Crates', 'root', [], 1);
    playlist('Warm up', crates, gens.filter((t) => t.energy <= 4).slice(0, 60).map((t) => t.id));
    playlist('Peak time', crates, gens.filter((t) => t.energy >= 8).slice(0, 60).map((t) => t.id));
    playlist('New this month', crates, gens.slice(-40).map((t) => t.id));
    // The duplicate sits in a playlist, so merging it has something to move.
    playlist('To sort', crates, [nTracks + 1, ...gens.slice(-9).map((t) => t.id)]);
    if (tables.has('djmdPlaylist') && cols('djmdPlaylist').has('SmartList')) {
      const smart = `<NODE Id="${pid + 1}" LogicalOperator="1" AutomaticUpdate="1"><CONDITION PropertyName="rating" Operator="3" ValueUnit="" ValueLeft="4" ValueRight=""/></NODE>`;
      insert('djmdPlaylist', { ID: String(++pid), Seq: ++seq, Name: 'Top rated (smart)', Attribute: 4, ParentID: 'root', SmartList: smart });
      playlists++;
    }

    // Gig history: harmonic, tempo-smooth chains with a rising energy curve.
    const camelot = (t: Gen): [number, boolean] => [CAMELOT_KEYS[t.keyIdx]![1], CAMELOT_KEYS[t.keyIdx]![2]];
    const compatible = (a: Gen, b: Gen): boolean => {
      const [na, ma] = camelot(a);
      const [nb, mb] = camelot(b);
      const d = Math.min((na - nb + 12) % 12, (nb - na + 12) % 12);
      return (ma === mb && d <= 1) || (na === nb && ma !== mb);
    };
    const gigsFolder = playlist('Gigs', 'root', [], 1);
    let hid = 0;
    let shid = 0;
    const pool = gens.filter((t) => t.genreId <= 5 || t.genreId === 8);
    for (let g = 0; g < nGigs; g++) {
      const len = int(14, 26);
      const used = new Set<number>();
      let cur = pick(pool.filter((t) => t.energy <= 5));
      const chain = [cur];
      used.add(cur.id);
      for (let n = 1; n < len; n++) {
        const target = 3 + (6 * n) / len;
        const options = pool
          .filter((t) => !used.has(t.id) && Math.abs(t.bpm - cur.bpm) <= 3 && compatible(cur, t))
          .sort((a, b) => Math.abs(a.energy - target) - Math.abs(b.energy - target));
        const next = options.length ? options[Math.min(options.length - 1, int(0, 3))]! : pick(pool.filter((t) => !used.has(t.id)));
        chain.push(next);
        used.add(next.id);
        cur = next;
      }
      const date = new Date((today ?? Date.UTC(2026, 11, 12)) - (nGigs - g) * 14 * 86400_000);
      const day = date.toISOString().slice(0, 10);
      const id = `h${++hid}`;
      insert('djmdHistory', { ID: id, Seq: hid, Name: `${day} ${pick(VENUES)}`, Attribute: 0, ParentID: 'root', DateCreated: day });
      chain.forEach((t, n) => insert('djmdSongHistory', { ID: `sh${++shid}`, HistoryID: id, ContentID: String(t.id), TrackNo: n + 1 }));
      if (g >= nGigs - 3) playlist(`${day} set`, gigsFolder, chain.map((t) => t.id));
    }

    db.exec('COMMIT');
    db.exec('VACUUM');
    const plain = db.export();
    if (plain[20] !== 80) throw new Error('Template lost its SQLCipher page reserve; use an encrypted Rekordbox library as the template.');
    const bytes = encryptDatabase(plain, randomBytes(16), { fileFormat: dec.fileFormat });
    return { bytes, stats: { tracks: nTracks + 1, playlists, gigs: nGigs, cues: cueCount }, files, musicFiles };
  } finally {
    db.close();
  }
}

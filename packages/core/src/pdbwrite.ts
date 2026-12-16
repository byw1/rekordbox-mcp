/**
 * Writer for the device library that CDJs/XDJs read from USB sticks and SD
 * cards (PIONEER/rekordbox/export.pdb, "DeviceSQL").
 *
 * Layout follows Deep Symmetry's "Database Exports" analysis
 * (https://djl-analysis.deepsymmetry.org/rekordbox-export-analysis/exports.html)
 * and mirrors what Rekordbox itself writes: a header page, then for each of
 * the 20 table types an index page followed by data pages. Rows are 4-byte
 * aligned, row indexes grow backwards from the end of each page in groups of
 * 16, and the menu tables (colours, columns, menu items) hold Rekordbox's
 * defaults. The result reads back with parseExportPdb.
 */

export interface PdbTrackIn {
  id: number;
  title: string;
  artist: string;
  album: string;
  genre: string;
  label: string;
  remixer: string;
  /** Key name as shown on the player, e.g. "Am" or "8A" */
  key: string;
  bpm: number;
  durationSec: number;
  rating: number;
  /** Rekordbox colour id 0–8 (0 = none) */
  colorId: number;
  bitrate: number;
  sampleRate: number;
  sampleDepth: number;
  fileSize: number;
  playCount: number;
  year: number | null;
  trackNumber: number;
  comment: string;
  /** YYYY-MM-DD */
  dateAdded: string | null;
  /** Path on the device from its root, e.g. /Contents/Artist/Album/file.mp3 */
  path: string;
  /** Analysis file path on the device, or '' */
  anlzPath: string;
  /** YYYY-MM-DD, when analysed */
  analyzeDate: string | null;
  fileType: string;
}

export interface PdbPlaylistIn {
  id: number;
  /** 0 = root */
  parentId: number;
  name: string;
  folder: boolean;
  trackIds: number[];
}

const PAGE = 4096;
const HEAP_START = 0x28;
const HEAP_SIZE = PAGE - HEAP_START;
const TABLE_COUNT = 20;

const enum T {
  Tracks = 0,
  Genres = 1,
  Artists = 2,
  Albums = 3,
  Labels = 4,
  Keys = 5,
  Colors = 6,
  PlaylistTree = 7,
  PlaylistEntries = 8,
  Columns = 16,
  MenuA = 17,
  MenuB = 18,
}

// ------------------------------------------------------------------ strings

/** Encodes a DeviceSQL string: short ASCII, long ASCII or UTF-16LE. */
export function deviceString(s: string): Buffer {
  // eslint-disable-next-line no-control-regex
  const ascii = /^[\x00-\x7f]*$/.test(s);
  if (ascii && s.length <= 126) {
    const b = Buffer.alloc(1 + s.length);
    b[0] = ((s.length + 1) << 1) | 1;
    b.write(s, 1, 'latin1');
    return b;
  }
  const body = ascii ? Buffer.from(s, 'latin1') : Buffer.from(s, 'utf16le');
  const b = Buffer.alloc(4 + body.length);
  b[0] = ascii ? 0x40 : 0x90;
  b.writeUInt16LE(body.length + 4, 1);
  body.copy(b, 4);
  return b;
}

/** Strings longer than this are cut so a track row always fits in one page. */
function clip(s: string, max = 250): string {
  return s.length > max ? s.slice(0, max) : s;
}

// ------------------------------------------------------------------ rows

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

/** Fixed-size row followed by a name string (genres, labels). */
function idNameRow(id: number, name: string): Buffer {
  return Buffer.concat([u32(id), deviceString(clip(name))]);
}

function keyRow(id: number, name: string): Buffer {
  return Buffer.concat([u32(id), u32(id), deviceString(clip(name))]);
}

function artistRow(id: number, name: string, shift: number): Buffer {
  const head = Buffer.alloc(10);
  head.writeUInt16LE(0x60, 0);
  head.writeUInt16LE(shift, 2);
  head.writeUInt32LE(id, 4);
  head[8] = 0x03;
  head[9] = 10;
  return Buffer.concat([head, deviceString(clip(name))]);
}

function albumRow(id: number, artistId: number, name: string, shift: number): Buffer {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0x80, 0);
  head.writeUInt16LE(shift, 2);
  head.writeUInt32LE(artistId, 8);
  head.writeUInt32LE(id, 12);
  head[20] = 0x03;
  head[21] = 22;
  return Buffer.concat([head, deviceString(clip(name))]);
}

const COLOR_NAMES = ['Pink', 'Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple'];

function colorRow(id: number, name: string): Buffer {
  const head = Buffer.alloc(8);
  head[4] = id;
  head[5] = id;
  return Buffer.concat([head, deviceString(name)]);
}

/** Browse columns as Rekordbox writes them (id, menu code, name). */
const COLUMNS: Array<[number, number, string]> = [
  [1, 128, 'GENRE'], [2, 129, 'ARTIST'], [3, 130, 'ALBUM'], [4, 131, 'TRACK'], [5, 133, 'BPM'], [6, 134, 'RATING'],
  [7, 135, 'YEAR'], [8, 136, 'REMIXER'], [9, 137, 'LABEL'], [10, 138, 'ORIGINAL ARTIST'], [11, 139, 'KEY'], [12, 141, 'CUE'],
  [13, 142, 'COLOR'], [14, 146, 'TIME'], [15, 147, 'BITRATE'], [16, 148, 'FILE NAME'], [17, 132, 'PLAYLIST'], [18, 152, 'HOT CUE BANK'],
  [19, 149, 'HISTORY'], [20, 145, 'SEARCH'], [21, 150, 'COMMENTS'], [22, 140, 'DATE ADDED'], [23, 151, 'DJ PLAY COUNT'], [24, 144, 'FOLDER'],
  [25, 161, 'DEFAULT'], [26, 162, 'ALPHABET'], [27, 170, 'MATCHING'],
];

function columnRow(id: number, code: number, name: string): Buffer {
  const text = Buffer.from(`￺${name}￻`, 'utf16le');
  const b = Buffer.alloc(8 + text.length);
  b.writeUInt16LE(id, 0);
  b.writeUInt16LE(code, 2);
  b[4] = 0x90;
  b.writeUInt16LE(text.length + 4, 5);
  text.copy(b, 8);
  return b;
}

/** Player menu layout tables (17 and 18), Rekordbox defaults. */
const MENU_A = '0100010063010000 0500060005010000 0600070063010000 0700080063010000 0800090063010000 09000a0063010000 0a000b0063010000 0d000f0063010000 0e00130004010000 0f00140006010000 1000150063010000 1200170063010000 0200020002000100 0300030003000200 0400040001000300 0b000c0063000400 1100050063000500 1300160063000600 1400120063000700 1b001a0063020800 1800110063000900 16001b0063000a00';
const MENU_B = '0100060001000000 1500070001000000 0e00080001000000 0800090001000000 09000a0001000000 0a000b0001000000 0f000d0001000000 0d000f0001000000 1700100001000000 1600110001000000 1900000000010000 1a00010000020000 0200020000030000 0300030000040000 0500040000050000 0600050000060000 0b000c0000070000';
const hexRows = (s: string): Buffer[] => s.split(' ').map((h) => Buffer.from(h, 'hex'));

const FILE_TYPES: Record<string, number> = { mp3: 0x01, m4a: 0x04, aac: 0x04, mp4: 0x04, flac: 0x05, wav: 0x0b, aif: 0x0c, aiff: 0x0c };

export interface TrackRefs {
  artistId: number;
  albumId: number;
  genreId: number;
  labelId: number;
  keyId: number;
  remixerId: number;
}

function trackRow(t: PdbTrackIn, refs: TrackRefs, shift: number): Buffer {
  const head = Buffer.alloc(0x88);
  head.writeUInt16LE(0x24, 0x00);
  head.writeUInt16LE(shift, 0x02);
  head.writeUInt32LE(0x000c0700, 0x04);
  head.writeUInt32LE(Math.max(0, Math.round(t.sampleRate)) >>> 0, 0x08);
  head.writeUInt32LE(Math.min(0xffffffff, Math.max(0, Math.round(t.fileSize))), 0x10);
  head.writeUInt16LE(0xfa80, 0x18);
  head.writeUInt16LE(0x05e7, 0x1a);
  head.writeUInt32LE(refs.keyId, 0x20);
  head.writeUInt32LE(refs.labelId, 0x28);
  head.writeUInt32LE(refs.remixerId, 0x2c);
  head.writeUInt32LE(Math.max(0, Math.round(t.bitrate)), 0x30);
  head.writeUInt32LE(Math.max(0, t.trackNumber | 0), 0x34);
  head.writeUInt32LE(Math.max(0, Math.round(t.bpm * 100)), 0x38);
  head.writeUInt32LE(refs.genreId, 0x3c);
  head.writeUInt32LE(refs.albumId, 0x40);
  head.writeUInt32LE(refs.artistId, 0x44);
  head.writeUInt32LE(t.id, 0x48);
  head.writeUInt16LE(Math.min(0xffff, Math.max(0, t.playCount | 0)), 0x4e);
  head.writeUInt16LE(Math.min(0xffff, Math.max(0, t.year ?? 0)), 0x50);
  head.writeUInt16LE(Math.min(0xffff, Math.max(0, t.sampleDepth | 0)), 0x52);
  head.writeUInt16LE(Math.min(0xffff, Math.max(0, Math.round(t.durationSec))), 0x54);
  head.writeUInt16LE(0x29, 0x56);
  head[0x58] = Math.min(8, Math.max(0, t.colorId | 0));
  head[0x59] = Math.min(5, Math.max(0, Math.round(t.rating)));
  head.writeUInt16LE(FILE_TYPES[t.fileType.toLowerCase().replace(/^\./, '')] ?? 0, 0x5a);
  head.writeUInt16LE(0x03, 0x5c);
  const filename = t.path.split('/').pop() ?? '';
  const strings = [
    '', // 0 isrc
    '', // 1 lyricist
    '3', // 2 (re-export counter in Rekordbox exports)
    '3', // 3
    '', // 4
    '', // 5 message
    '', // 6 publish track info
    'ON', // 7 autoload hot cues
    '', // 8
    '', // 9
    t.dateAdded ?? '', // 10 date added
    '', // 11 release date
    '', // 12 mix name
    '', // 13
    t.anlzPath, // 14 analysis path
    t.anlzPath ? (t.analyzeDate ?? t.dateAdded ?? '') : '', // 15 analysis date
    clip(t.comment), // 16 comment
    clip(t.title), // 17 title
    '', // 18
    clip(filename), // 19 file name
    t.path, // 20 file path
  ].map(deviceString);
  let at = head.length;
  for (let i = 0; i < strings.length; i++) {
    head.writeUInt16LE(at, 0x5e + i * 2);
    at += strings[i]!.length;
  }
  return Buffer.concat([head, ...strings]);
}

function playlistTreeRow(p: PdbPlaylistIn, sortOrder: number): Buffer {
  const head = Buffer.alloc(0x14);
  head.writeUInt32LE(p.parentId, 0x00);
  head.writeUInt32LE(sortOrder, 0x08);
  head.writeUInt32LE(p.id, 0x0c);
  head.writeUInt32LE(p.folder ? 1 : 0, 0x10);
  return Buffer.concat([head, deviceString(clip(p.name))]);
}

function playlistEntryRow(index: number, trackId: number, playlistId: number): Buffer {
  const b = Buffer.alloc(12);
  b.writeUInt32LE(index, 0);
  b.writeUInt32LE(trackId, 4);
  b.writeUInt32LE(playlistId, 8);
  return b;
}

// ------------------------------------------------------------------ pages

const align4 = (n: number): number => (n + 3) & ~3;

/** Bytes the row index takes for n rows (2 per offset + 4 per group of 16). */
const indexBytes = (n: number): number => n * 2 + Math.ceil(n / 16) * 4;

/** Packs rows into data pages. Rows that use an index_shift get it from `make(shift)`. */
function packRows(rows: Array<(shift: number) => Buffer>): Buffer[][] {
  const pages: Buffer[][] = [];
  let cur: Buffer[] = [];
  let used = 0;
  for (const make of rows) {
    const row = make(cur.length * 0x20);
    const size = align4(row.length);
    if (size + indexBytes(1) > HEAP_SIZE) throw new Error('A row is too large for a page');
    // Full groups reserve all 16 offsets, so check against the whole group.
    const groupsAfter = Math.ceil((cur.length + 1) / 16);
    if (cur.length && used + size + groupsAfter * 36 > HEAP_SIZE) {
      pages.push(cur);
      cur = [make(0)];
      used = align4(cur[0]!.length);
      continue;
    }
    cur.push(row);
    used += size;
  }
  if (cur.length) pages.push(cur);
  return pages;
}

function dataPage(index: number, type: number, next: number, seq: number, rows: Buffer[]): Buffer {
  const page = Buffer.alloc(PAGE);
  page.writeUInt32LE(index, 0x04);
  page.writeUInt32LE(type, 0x08);
  page.writeUInt32LE(next, 0x0c);
  page.writeUInt32LE(seq, 0x10);
  const n = rows.length;
  page.writeUIntLE((n & 0x1fff) | ((n & 0x7ff) << 13), 0x18, 3);
  page[0x1b] = 0x24;
  let at = 0;
  const offsets: number[] = [];
  for (const r of rows) {
    offsets.push(at);
    r.copy(page, HEAP_START + at);
    at += align4(r.length);
  }
  page.writeUInt16LE(Math.max(0, HEAP_SIZE - at - indexBytes(n)), 0x1c);
  page.writeUInt16LE(at, 0x1e);
  page.writeUInt16LE(n, 0x20); // rows touched by the last transaction
  page.writeUInt16LE(0, 0x22); // first row touched
  for (let g = 0; g * 16 < n; g++) {
    const gEnd = PAGE - g * 36;
    const inGroup = Math.min(16, n - g * 16);
    const mask = inGroup === 16 ? 0xffff : (1 << inGroup) - 1;
    page.writeUInt16LE(mask, gEnd - 2); // transaction flags
    page.writeUInt16LE(mask, gEnd - 4); // present flags
    for (let i = 0; i < inGroup; i++) page.writeUInt16LE(offsets[g * 16 + i]!, gEnd - 6 - i * 2);
  }
  return page;
}

function indexPage(index: number, type: number, next: number, firstData: number | null, seq: number): Buffer {
  const page = Buffer.alloc(PAGE);
  page.writeUInt32LE(index, 0x04);
  page.writeUInt32LE(type, 0x08);
  page.writeUInt32LE(next, 0x0c);
  page.writeUInt32LE(seq, 0x10);
  page[0x1b] = 0x64;
  page.writeUInt16LE(0x1fff, 0x20);
  page.writeUInt16LE(0x1fff, 0x22);
  page.writeUInt16LE(0x03ec, 0x24);
  page.writeUInt16LE(0, 0x26);
  page.writeUInt32LE(index, 0x28);
  page.writeUInt32LE(firstData ?? 0x03ffffff, 0x2c);
  page.writeUInt32LE(0x03ffffff, 0x30);
  page.writeUInt32LE(0, 0x34);
  page.writeUInt16LE(0, 0x38);
  page.writeUInt16LE(0x1fff, 0x3a);
  for (let at = 0x3c; at + 4 <= PAGE - 20; at += 4) page.writeUInt32LE(0x1ffffff8, at);
  return page;
}

// ------------------------------------------------------------------ the file

export interface PdbInput {
  tracks: PdbTrackIn[];
  playlists: PdbPlaylistIn[];
}

/** Builds a complete export.pdb. Throws on duplicate or missing ids. */
export function writeExportPdb(input: PdbInput): Buffer {
  const trackIds = new Set<number>();
  for (const t of input.tracks) {
    if (!(t.id > 0) || trackIds.has(t.id)) throw new Error(`Bad or duplicate track id ${t.id}`);
    trackIds.add(t.id);
  }

  const dict = () => {
    const m = new Map<string, number>();
    return { m, id: (name: string): number => (name ? (m.get(name) ?? m.set(name, m.size + 1).get(name)!) : 0) };
  };
  const artists = dict();
  const genres = dict();
  const labels = dict();
  const keys = dict();
  const albums = new Map<string, { id: number; name: string; artistId: number }>();
  const refs = new Map<number, TrackRefs>();
  for (const t of input.tracks) {
    const artistId = artists.id(t.artist);
    let albumId = 0;
    if (t.album) {
      const k = `${t.album}\u0000${artistId}`;
      albumId = (albums.get(k) ?? albums.set(k, { id: albums.size + 1, name: t.album, artistId }).get(k)!).id;
    }
    refs.set(t.id, { artistId, albumId, genreId: genres.id(t.genre), labelId: labels.id(t.label), keyId: keys.id(t.key), remixerId: artists.id(t.remixer) });
  }

  const sortOrder = new Map<number, number>();
  const tables = new Map<number, Array<(shift: number) => Buffer>>();
  tables.set(T.Tracks, input.tracks.map((t) => (s: number) => trackRow(t, refs.get(t.id)!, s)));
  tables.set(T.Genres, [...genres.m].map(([n, id]) => () => idNameRow(id, n)));
  tables.set(T.Artists, [...artists.m].map(([n, id]) => (s: number) => artistRow(id, n, s)));
  tables.set(T.Albums, [...albums.values()].map((a) => (s: number) => albumRow(a.id, a.artistId, a.name, s)));
  tables.set(T.Labels, [...labels.m].map(([n, id]) => () => idNameRow(id, n)));
  tables.set(T.Keys, [...keys.m].map(([n, id]) => () => keyRow(id, n)));
  tables.set(T.Colors, COLOR_NAMES.map((n, i) => () => colorRow(i + 1, n)));
  tables.set(
    T.PlaylistTree,
    input.playlists.map((p) => {
      const order = sortOrder.get(p.parentId) ?? 0;
      sortOrder.set(p.parentId, order + 1);
      return () => playlistTreeRow(p, order);
    }),
  );
  tables.set(
    T.PlaylistEntries,
    input.playlists.filter((p) => !p.folder).flatMap((p) => p.trackIds.filter((id) => trackIds.has(id)).map((tid, i) => () => playlistEntryRow(i + 1, tid, p.id))),
  );
  tables.set(T.Columns, COLUMNS.map(([id, code, name]) => () => columnRow(id, code, name)));
  tables.set(T.MenuA, hexRows(MENU_A).map((b) => () => b));
  tables.set(T.MenuB, hexRows(MENU_B).map((b) => () => b));

  // Lay out pages: header, then per table an index page and its data pages
  // (or one blank page for an empty table, as Rekordbox does).
  const out: Buffer[] = [Buffer.alloc(PAGE)];
  const pointers: Array<{ type: number; empty: number; first: number; last: number }> = [];
  const pending: Array<{ type: number; first: number; dataPages: Buffer[][] }> = [];
  let pageNo = 1;
  for (let type = 0; type < TABLE_COUNT; type++) {
    const dataPages = packRows(tables.get(type) ?? []);
    const first = pageNo;
    pageNo += 1 + Math.max(1, dataPages.length);
    pending.push({ type, first, dataPages });
  }
  let seq = 1;
  for (const p of pending) {
    const empty = pageNo++; // spare page past the table, like Rekordbox's empty_candidate
    if (!p.dataPages.length) {
      out.push(indexPage(p.first, p.type, p.first + 1, null, seq++));
      out.push(Buffer.alloc(PAGE));
      pointers.push({ type: p.type, empty: p.first + 1, first: p.first, last: p.first });
      pageNo--; // the blank page after the index serves as the empty candidate
      continue;
    }
    out.push(indexPage(p.first, p.type, p.first + 1, p.first + 1, seq++));
    p.dataPages.forEach((rows, i) => {
      const idx = p.first + 1 + i;
      const next = i === p.dataPages.length - 1 ? empty : idx + 1;
      out.push(dataPage(idx, p.type, next, seq++, rows));
    });
    pointers.push({ type: p.type, empty, first: p.first, last: p.first + p.dataPages.length });
  }
  // Spare pages for the non-empty tables' empty candidates.
  while (out.length < pageNo) out.push(Buffer.alloc(PAGE));

  const header = out[0]!;
  header.writeUInt32LE(PAGE, 0x04);
  header.writeUInt32LE(TABLE_COUNT, 0x08);
  header.writeUInt32LE(pageNo, 0x0c);
  header.writeUInt32LE(5, 0x10);
  header.writeUInt32LE(seq, 0x14);
  pointers.forEach((ptr, i) => {
    const at = 0x1c + i * 16;
    header.writeUInt32LE(ptr.type, at);
    header.writeUInt32LE(ptr.empty, at + 4);
    header.writeUInt32LE(ptr.first, at + 8);
    header.writeUInt32LE(ptr.last, at + 12);
  });
  return Buffer.concat(out);
}

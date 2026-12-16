import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deviceAnlzPath,
  deviceAudioPath,
  deviceString,
  openDeviceLibrary,
  parseExportPdb,
  parseKey,
  planUsbExport,
  rewriteAnlzPath,
  runUsbExport,
  safeSegment,
  writeExportPdb,
  type PdbTrackIn,
  type RekordboxLibrary,
  type Track,
} from '../src/index.js';

const FIX = join(__dirname, 'fixtures');
const RB_PDB = readFileSync(join(FIX, 'usb', 'PIONEER', 'rekordbox', 'export.pdb'));
const PAGE = 4096;

function pdbTrack(id: number, p: Partial<PdbTrackIn> = {}): PdbTrackIn {
  return {
    id, title: `Title ${id}`, artist: `Artist ${id % 7}`, album: `Album ${id % 5}`, genre: id % 2 ? 'Techno' : 'House', label: 'Label', remixer: '',
    key: ['Am', 'Fm', 'C', '8A'][id % 4]!, bpm: 120 + (id % 10) + 0.5, durationSec: 300 + id, rating: id % 6, colorId: id % 9, bitrate: 320,
    sampleRate: 44100, sampleDepth: 16, fileSize: 1_000_000 + id, playCount: id % 3, year: 2020, trackNumber: 1, comment: `c${id}`,
    dateAdded: '2024-05-01', path: `/Contents/A/B/track ${id}.mp3`, anlzPath: deviceAnlzPath(`/Contents/A/B/track ${id}.mp3`), analyzeDate: '2024-05-02', fileType: 'mp3',
    ...p,
  };
}

/** Walks the table pointers and page links of an export.pdb, like a player would. */
function tables(buf: Buffer): Map<number, { first: number; last: number; pages: number[] }> {
  const out = new Map<number, { first: number; last: number; pages: number[] }>();
  const n = buf.readUInt32LE(8);
  for (let i = 0; i < n; i++) {
    const at = 0x1c + i * 16;
    const type = buf.readUInt32LE(at);
    const first = buf.readUInt32LE(at + 8);
    const last = buf.readUInt32LE(at + 12);
    const pages: number[] = [];
    let p = first;
    for (let guard = 0; guard < 10_000; guard++) {
      pages.push(p);
      if (p === last) break;
      p = buf.readUInt32LE(p * PAGE + 12);
    }
    out.set(type, { first, last, pages });
  }
  return out;
}

describe('export.pdb writer', () => {
  it('encodes DeviceSQL strings like Rekordbox', () => {
    expect(deviceString('')).toEqual(Buffer.from([0x03]));
    expect(deviceString('Dm')).toEqual(Buffer.from([0x07, 0x44, 0x6d]));
    const long = deviceString('x'.repeat(200));
    expect(long[0]).toBe(0x40);
    expect(long.readUInt16LE(1)).toBe(204);
    const wide = deviceString('Café');
    expect(wide[0]).toBe(0x90);
    expect(wide.subarray(4).toString('utf16le')).toBe('Café');
  });

  it('round-trips tracks and playlists through the reader', () => {
    const tracks = Array.from({ length: 60 }, (_, i) => pdbTrack(i + 1));
    tracks[3]!.title = 'Ünïcødé – 東京';
    tracks[4]!.artist = 'Röyksopp';
    const buf = writeExportPdb({
      tracks,
      playlists: [
        { id: 1, parentId: 0, name: 'Gigs', folder: true, trackIds: [] },
        { id: 2, parentId: 1, name: 'Friday', folder: false, trackIds: [5, 4, 3, 2, 1] },
        { id: 3, parentId: 0, name: 'Everything', folder: false, trackIds: tracks.map((t) => t.id) },
      ],
    });
    expect(buf.length % PAGE).toBe(0);
    const back = parseExportPdb(buf);
    expect(back.tracks).toHaveLength(60);
    const t4 = back.tracks.find((t) => t.id === '4')!;
    expect(t4).toMatchObject({ title: 'Ünïcødé – 東京', artist: 'Artist 4', album: 'Album 4', genre: 'House', label: 'Label', key: 'Am', bpm: 124.5, durationSec: 304, rating: 4, comment: 'c4', path: '/Contents/A/B/track 4.mp3', filename: 'track 4.mp3', dateAdded: '2024-05-01', year: 2020, sampleRate: 44100, playCount: 1 });
    expect(t4.anlzPath).toMatch(/^\/PIONEER\/USBANLZ\/P[0-9A-F]{3}\/[0-9A-F]{8}\/ANLZ0000\.DAT$/);
    expect(back.tracks.find((t) => t.id === '5')!.artist).toBe('Röyksopp');
    expect(back.playlists.map((p) => [p.name, p.folder, p.parentId])).toEqual(expect.arrayContaining([['Gigs', true, '0'], ['Friday', false, '1'], ['Everything', false, '0']]));
    expect(back.playlists.find((p) => p.name === 'Friday')!.trackIds).toEqual(['5', '4', '3', '2', '1']);
    expect(back.playlists.find((p) => p.name === 'Everything')!.trackIds).toHaveLength(60);
  });

  it('spreads big tables over many pages with valid links and row indexes', () => {
    const tracks = Array.from({ length: 800 }, (_, i) => pdbTrack(i + 1, { comment: 'z'.repeat(i % 120) }));
    const buf = writeExportPdb({ tracks, playlists: [{ id: 1, parentId: 0, name: 'All', folder: false, trackIds: tracks.map((t) => t.id) }] });
    const t = tables(buf);
    expect(t.size).toBe(20);
    expect(t.get(0)!.pages.length).toBeGreaterThan(20);
    expect(t.get(8)!.pages.length).toBeGreaterThan(2); // 800 entries > one page
    for (const { pages } of t.values()) {
      const [index, ...data] = pages;
      expect(buf[index! * PAGE + 0x1b]).toBe(0x64);
      for (const p of data) {
        const base = p * PAGE;
        expect(buf.readUInt32LE(base + 4)).toBe(p);
        expect(buf[base + 0x1b]).toBe(0x24);
        const counts = buf.readUIntLE(base + 0x18, 3);
        const n = counts & 0x1fff;
        expect(counts >> 13).toBe(n);
        const used = buf.readUInt16LE(base + 0x1e);
        const free = buf.readUInt16LE(base + 0x1c);
        expect(used + free + n * 2 + Math.ceil(n / 16) * 4).toBe(PAGE - 0x28);
        // Rows never run into the row index.
        expect(0x28 + used).toBeLessThanOrEqual(PAGE - Math.ceil(n / 16) * 36);
      }
    }
    const back = parseExportPdb(buf);
    expect(back.tracks).toHaveLength(800);
    expect(back.playlists[0]!.trackIds).toHaveLength(800);
    expect(new Set(back.tracks.map((x) => x.id)).size).toBe(800);
  });

  it('matches the layout Rekordbox writes (header, index pages, menu tables)', () => {
    const buf = writeExportPdb({ tracks: [pdbTrack(1)], playlists: [] });
    expect(buf.readUInt32LE(0)).toBe(0);
    expect(buf.readUInt32LE(4)).toBe(RB_PDB.readUInt32LE(4)); // page size
    expect(buf.readUInt32LE(8)).toBe(RB_PDB.readUInt32LE(8)); // 20 tables
    expect(buf.readUInt32LE(0x10)).toBe(RB_PDB.readUInt32LE(0x10));
    const mine = tables(buf);
    const theirs = tables(RB_PDB);
    expect([...mine.keys()]).toEqual([...theirs.keys()]);
    // An empty table's index page is byte-identical apart from page numbers and sequence.
    const norm = (b: Buffer, p: number): string => {
      const pg = Buffer.from(b.subarray(p * PAGE, (p + 1) * PAGE));
      for (const at of [4, 12, 16, 0x28]) pg.writeUInt32LE(0, at);
      return pg.toString('hex');
    };
    expect(norm(buf, mine.get(9)!.first)).toBe(norm(RB_PDB, theirs.get(9)!.first));
    // Colours, columns and menu tables hold the same rows as Rekordbox's.
    const rowBytes = (b: Buffer, type: number): string[] => {
      const [, ...data] = tables(b).get(type)!.pages;
      return data.flatMap((p) => {
        const base = p * PAGE;
        const n = b.readUIntLE(base + 0x18, 3) & 0x1fff;
        const offs = Array.from({ length: n }, (_, i) => b.readUInt16LE(base + PAGE - Math.floor(i / 16) * 36 - 6 - (i % 16) * 2));
        return offs.map((o, i) => b.subarray(base + 0x28 + o, base + 0x28 + (i + 1 < n ? offs[i + 1]! : b.readUInt16LE(base + 0x1e))).toString('hex'));
      });
    };
    for (const type of [6, 16, 17, 18]) expect(rowBytes(buf, type)).toEqual(rowBytes(RB_PDB, type));
  });

  it('reads Rekordbox’s own export with the packed row counts', () => {
    const d = parseExportPdb(RB_PDB);
    expect(d.tracks.map((t) => t.title).sort()).toEqual(['Demo Track 1', 'Demo Track 2']);
  });
});

describe('ANLZ path rewrite', () => {
  it('points the PPTH tag at the copy and keeps the rest', () => {
    const dat = readFileSync(join(FIX, 'anlz', 'ANLZ0000.DAT'));
    const out = rewriteAnlzPath(dat, '/Contents/Artist/Album/My Track.mp3');
    expect(out.toString('latin1', 0, 4)).toBe('PMAI');
    expect(out.readUInt32BE(8)).toBe(out.length);
    const at = out.indexOf('PPTH', 0, 'latin1');
    expect(at).toBeGreaterThan(0);
    const len = out.readUInt32BE(at + 12);
    expect(Buffer.from(out.subarray(at + 16, at + 16 + len)).swap16().toString('utf16le')).toBe('/Contents/Artist/Album/My Track.mp3\u0000');
    // Tags after PPTH are intact.
    const tagsAfter = (b: Buffer, from: number): string[] => {
      const list: string[] = [];
      for (let p = from; p + 12 <= b.length; p += b.readUInt32BE(p + 8)) list.push(b.toString('latin1', p, p + 4));
      return list;
    };
    expect(tagsAfter(out, out.readUInt32BE(4))).toEqual(tagsAfter(dat, dat.readUInt32BE(4)));
    expect(rewriteAnlzPath(Buffer.from('nope'), '/x')).toEqual(Buffer.from('nope'));
  });
});

describe('device paths', () => {
  it('makes FAT-safe paths', () => {
    expect(safeSegment('AC/DC: Live?')).toBe('AC DC Live');
    expect(safeSegment('con')).toBe('_con');
    expect(safeSegment('...')).toBe('Unknown');
    expect(deviceAudioPath({ artist: 'Bicep', album: '', title: 'Glue', fileType: 'mp3', path: '/Users/me/Music/Bicep - Glue.mp3' })).toBe('/Contents/Bicep/UnknownAlbum/Bicep - Glue.mp3');
    expect(deviceAudioPath({ artist: '', album: 'X', title: 'T', fileType: 'wav', path: 'C:\\Music\\t.wav' })).toBe('/Contents/UnknownArtist/X/t.wav');
  });
});

// ---------------------------------------------------------------- full export against a fake library

function fakeLibrary(dir: string, n: number): { lib: RekordboxLibrary; tracks: Track[] } {
  const music = join(dir, 'music');
  const data = join(dir, 'rekordbox');
  mkdirSync(music, { recursive: true });
  mkdirSync(join(data, 'share', 'PIONEER', 'USBANLZ', 'abc', 'x1'), { recursive: true });
  writeFileSync(join(data, 'share', 'PIONEER', 'USBANLZ', 'abc', 'x1', 'ANLZ0000.DAT'), readFileSync(join(FIX, 'anlz', 'ANLZ0000.DAT')));
  writeFileSync(join(data, 'share', 'PIONEER', 'USBANLZ', 'abc', 'x1', 'ANLZ0000.EXT'), readFileSync(join(FIX, 'anlz', 'ANLZ0000.EXT')));
  const tracks: Track[] = [];
  for (let i = 1; i <= n; i++) {
    const path = join(music, `Song ${i}.mp3`);
    writeFileSync(path, Buffer.alloc(1000 + i, i));
    const k = parseKey('8A');
    tracks.push({
      id: String(100 + i), title: `Song ${i}`, artist: i % 2 ? 'Bicep' : 'Floating Points', album: 'LP', genre: 'Electronic', label: 'Ninja', remixer: '',
      key: '8A', camelot: '8A', bpm: 124, durationSec: 360, rating: 4, color: 'Blue', comment: '', year: 2021, dateAdded: '2024-01-01', playCount: 2,
      path, fileType: 'mp3', bitrate: 320, myTags: [], analysed: true, isSample: false, source: 'local', anlzPath: i === 1 ? '/PIONEER/USBANLZ/abc/x1/ANLZ0000.DAT' : null,
      _key: k, _text: '', _smart: {} as Track['_smart'],
    });
  }
  tracks.push({ ...tracks[0]!, id: '999', title: 'Streamed', source: 'streaming', path: 'soundcloud:tracks:1', anlzPath: null });
  tracks.push({ ...tracks[0]!, id: '998', title: 'Gone', path: join(music, 'gone.mp3'), anlzPath: null });
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const lib = {
    dataDir: data,
    track: (id: string) => byId.get(id),
    analysisFiles: (id: string) => {
      const t = byId.get(id);
      if (!t?.anlzPath) return { dat: null, ext: null, ex2: null };
      const dat = join(data, 'share', ...t.anlzPath.split('/').filter(Boolean));
      return { dat, ext: dat.replace(/DAT$/, 'EXT'), ex2: null };
    },
    query: () => ({ columns: [], rows: [], truncated: false }),
  } as unknown as RekordboxLibrary;
  return { lib, tracks };
}

describe('USB export', () => {
  it('plans, writes a stick the reader (and gig_prep) can open, then merges a second set', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-usb-'));
    const { lib, tracks } = fakeLibrary(dir, 4);
    const stick = join(dir, 'STICK');
    mkdirSync(stick);
    const ids = [...tracks.slice(0, 3).map((t) => t.id), '999', '998'];

    const plan = await planUsbExport(lib, { root: stick, playlists: [{ name: 'Friday', trackIds: ids }] });
    expect(plan.mode).toBe('new');
    expect(plan.tracks.map((t) => t.status)).toEqual(['copy', 'copy', 'copy', 'streaming', 'missing-file']);
    expect(plan.playlists).toEqual([{ name: 'Friday', tracks: 3, replaces: false }]);
    expect(plan.warnings.join(' ')).toMatch(/streaming/);
    expect(plan.warnings.join(' ')).toMatch(/can't be found/);
    expect(existsSync(join(stick, 'PIONEER'))).toBe(false); // planning writes nothing

    const res = await runUsbExport(lib, { root: stick, playlists: [{ name: 'Friday', trackIds: ids }], folder: 'Rekordbox Companion' });
    expect(res.copied).toBe(3);
    expect(res.analysisCopied).toBe(1);
    const dev = await openDeviceLibrary(stick);
    expect(dev!.tracks.map((t) => t.title).sort()).toEqual(['Song 1', 'Song 2', 'Song 3']);
    const friday = dev!.playlists.find((p) => p.name === 'Friday')!;
    const folder = dev!.playlists.find((p) => p.folder)!;
    expect(folder.name).toBe('Rekordbox Companion');
    expect(friday.parentId).toBe(folder.id);
    expect(friday.trackIds.map((id) => dev!.tracks.find((t) => t.id === id)!.title)).toEqual(['Song 1', 'Song 2', 'Song 3']);
    const s1 = dev!.tracks.find((t) => t.title === 'Song 1')!;
    expect(s1.path).toBe('/Contents/Bicep/LP/Song 1.mp3');
    expect(readFileSync(join(stick, 'Contents', 'Bicep', 'LP', 'Song 1.mp3'))).toEqual(readFileSync(tracks[0]!.path));
    const anlz = readFileSync(join(stick, ...s1.anlzPath.split('/').filter(Boolean)));
    const at = anlz.indexOf('PPTH', 0, 'latin1');
    expect(Buffer.from(anlz.subarray(at + 16, at + 16 + anlz.readUInt32BE(at + 12))).swap16().toString('utf16le')).toBe('/Contents/Bicep/LP/Song 1.mp3\u0000');
    expect(existsSync(join(stick, ...s1.anlzPath.replace(/DAT$/, 'EXT').split('/').filter(Boolean)))).toBe(true);
    expect(dev!.tracks.find((t) => t.title === 'Song 2')!.anlzPath).toBe('');

    // Second export: new playlist plus a re-export of Friday with a different order.
    const plan2 = await planUsbExport(lib, { root: stick, playlists: [{ name: 'Friday', trackIds: [tracks[2]!.id, tracks[0]!.id] }, { name: 'Saturday', trackIds: [tracks[3]!.id, tracks[0]!.id] }], folder: 'Rekordbox Companion' });
    expect(plan2.mode).toBe('update');
    expect(plan2.tracks.find((t) => t.id === tracks[0]!.id)!.status).toBe('on-stick');
    expect(plan2.playlists).toEqual([{ name: 'Friday', tracks: 2, replaces: true }, { name: 'Saturday', tracks: 2, replaces: false }]);
    const res2 = await runUsbExport(lib, { root: stick, playlists: [{ name: 'Friday', trackIds: [tracks[2]!.id, tracks[0]!.id] }, { name: 'Saturday', trackIds: [tracks[3]!.id, tracks[0]!.id] }], folder: 'Rekordbox Companion' });
    expect(res2.copied).toBe(1);
    expect(res2.skipped).toBe(2);
    expect(res2.backupDir).not.toBeNull();
    expect(res2.totalTracksOnStick).toBe(4);
    const dev2 = await openDeviceLibrary(stick);
    const title = (id: string) => dev2!.tracks.find((t) => t.id === id)!.title;
    expect(dev2!.playlists.filter((p) => !p.folder).map((p) => p.name).sort()).toEqual(['Friday', 'Saturday']);
    expect(dev2!.playlists.find((p) => p.name === 'Friday')!.trackIds.map(title)).toEqual(['Song 3', 'Song 1']);
    expect(dev2!.playlists.find((p) => p.name === 'Saturday')!.trackIds.map(title)).toEqual(['Song 4', 'Song 1']);
    // Track ids stay stable across exports.
    expect(dev2!.tracks.find((t) => t.title === 'Song 1')!.id).toBe(s1.id);
  });

  it("refuses a stick Rekordbox wrote unless replace is set, and backs it up", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-usb-'));
    const { lib, tracks } = fakeLibrary(dir, 2);
    const stick = join(dir, 'RBSTICK');
    mkdirSync(join(stick, 'PIONEER', 'rekordbox'), { recursive: true });
    writeFileSync(join(stick, 'PIONEER', 'rekordbox', 'export.pdb'), RB_PDB);
    writeFileSync(join(stick, 'PIONEER', 'rekordbox', 'exportExt.pdb'), Buffer.alloc(4096));
    const req = { root: stick, playlists: [{ name: 'Set', trackIds: [tracks[0]!.id] }] };
    const plan = await planUsbExport(lib, req);
    expect(plan.mode).toBe('blocked');
    expect(plan.blocked).toMatch(/Rekordbox wrote/);
    await expect(runUsbExport(lib, req)).rejects.toThrow(/Rekordbox wrote/);
    expect(readFileSync(join(stick, 'PIONEER', 'rekordbox', 'export.pdb'))).toEqual(RB_PDB);

    const res = await runUsbExport(lib, { ...req, replace: true });
    expect(res.plan.mode).toBe('replace');
    expect(readFileSync(join(res.backupDir!, 'export.pdb'))).toEqual(RB_PDB);
    expect(existsSync(join(res.backupDir!, 'exportExt.pdb'))).toBe(true);
    expect(existsSync(join(stick, 'PIONEER', 'rekordbox', 'exportExt.pdb'))).toBe(false);
    expect((await openDeviceLibrary(stick))!.tracks.map((t) => t.title)).toEqual(['Song 1']);
  });

  it('never writes into the Rekordbox library folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-usb-'));
    const { lib, tracks } = fakeLibrary(dir, 1);
    const plan = await planUsbExport(lib, { root: join(dir, 'rekordbox', 'share'), playlists: [{ name: 'x', trackIds: [tracks[0]!.id] }] });
    expect(plan.mode).toBe('blocked');
    expect(plan.blocked).toMatch(/Rekordbox library/);
    const plan2 = await planUsbExport(lib, { root: join(dir, 'nope'), playlists: [{ name: 'x', trackIds: [tracks[0]!.id] }] });
    expect(plan2.blocked).toMatch(/doesn't exist/);
  });
});

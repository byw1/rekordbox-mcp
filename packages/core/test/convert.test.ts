/**
 * Serato, Traktor and Engine DJ: reading synthetic libraries in each app's own
 * format, planning the import, and round-tripping what we write for them.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildCrate,
  buildMarkers,
  findDjLibraries,
  foreignToXml,
  LibraryEditor,
  MemoryDatabase,
  mp3TagWithMarkers,
  openDjLibrary,
  parseCrate,
  parseId3,
  parseMarkers,
  parseRekordboxXml,
  parseTraktorNml,
  planConvertExport,
  planConvertImport,
  readSeratoMarkers,
  RekordboxLibrary,
  runConvertExport,
  seratoRoot,
  snap,
  traktorLocation,
  traktorPath,
  type ForeignCue,
} from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');
const cue = (pad: number | null, timeMs: number, name = '', loopEndMs: number | null = null): ForeignCue => ({ pad, timeMs, loopEndMs, name });
const tmp = (): string => mkdtempSync(join(tmpdir(), 'rbc-convert-'));
/** Paths as Rekordbox and the crates write them, on Windows too. */
const fwd = (p: string): string => p.replace(/\\/g, '/');
const put = (path: string, data: string | Uint8Array): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  return path;
};

let lib: RekordboxLibrary;
beforeAll(async () => {
  lib = await RekordboxLibrary.openFile(join(FIX, 'small', 'master.db'), join(FIX, 'small'));
});

/** Three library tracks that have no cues, and one that has some. */
const bare = () => lib.allTracks().filter((t) => !lib.cues(t.id).length && !t.isSample && t.source !== 'streaming').slice(0, 3);
const cued = () => lib.allTracks().find((t) => lib.cues(t.id).length && !t.isSample)!;

describe('Serato', () => {
  const chunk = (tag: string, data: Buffer): Buffer => {
    const h = Buffer.alloc(8);
    h.write(tag, 'latin1');
    h.writeUInt32BE(data.length, 4);
    return Buffer.concat([h, data]);
  };
  const wide = (s: string): Buffer => Buffer.from(s, 'utf16le').swap16();

  it('writes cue data that reads back the same, whatever its length', () => {
    for (let n = 0; n < 40; n++) {
      const cues = [cue(0, 0, 'x'.repeat(n)), cue(3, 61234, 'Drop é ✓'), cue(null, 90000, 'Loop', 97500)];
      // A loop has no pad in Serato, so it takes the first free one.
      expect(parseMarkers(buildMarkers(cues))).toEqual([cues[0], cues[1], { ...cues[2]!, pad: 1 }]);
    }
  });

  it('gives memory cues the pads that are left and stops at eight', () => {
    const back = parseMarkers(buildMarkers([cue(null, 10), cue(0, 20), ...Array.from({ length: 9 }, (_, i) => cue(null, 1000 + i))]));
    expect(back).toHaveLength(8);
    expect(back.find((c) => c.timeMs === 20)!.pad).toBe(0);
    expect(back.find((c) => c.timeMs === 10)!.pad).toBe(1);
  });

  it('survives damaged cue data', () => {
    const good = buildMarkers([cue(0, 1000, 'A')]);
    for (let i = 0; i < 300; i += 7) expect(() => parseMarkers(good.subarray(0, i))).not.toThrow();
    expect(parseMarkers(Buffer.from('nope'))).toEqual([]);
  });

  it('adds cues to a copy of an MP3 and keeps its other tags and audio', async () => {
    const dir = tmp();
    const audio = Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);
    const title = Buffer.concat([Buffer.from('TIT2', 'latin1'), Buffer.from([0, 0, 0, 5, 0, 0]), Buffer.from('\0Song', 'latin1')]);
    for (const major of [3, 4]) {
      const src = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, major, 0, 0, 0, 0, 0, title.length]), title, audio]);
      const once = mp3TagWithMarkers(src, buildMarkers([cue(0, 5, 'old')]))!;
      const first = Buffer.concat([once.tag, src.subarray(once.audioAt)]);
      const twice = mp3TagWithMarkers(first, buildMarkers([cue(2, 4321, 'new')]))!;
      const out = Buffer.concat([twice.tag, first.subarray(twice.audioAt)]);
      expect(parseId3(out)!.frames.map((f) => f.id)).toEqual(['TIT2', 'GEOB']);
      expect(out.subarray(parseId3(out)!.size).equals(audio)).toBe(true);
      const file = put(join(dir, `${major}.mp3`), out);
      expect(parseMarkers((await readSeratoMarkers(file))!)).toEqual([cue(2, 4321, 'new')]);
    }
  });

  it('reads cues from FLAC, AIFF and WAV files too', async () => {
    const dir = tmp();
    const markers = buildMarkers([cue(1, 2500, 'In')]);
    const id3 = mp3TagWithMarkers(Buffer.alloc(0), markers)!.tag;
    const wrapped = Buffer.concat([Buffer.from('application/octet-stream\0\0Serato Markers2\0', 'latin1'), markers]).toString('base64');
    const comment = Buffer.from(`SERATO_MARKERS_V2=${wrapped}`);
    const le = (n: number): Buffer => {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(n);
      return b;
    };
    const be = (n: number): Buffer => Buffer.from(le(n)).reverse();
    const vorbis = Buffer.concat([le(3), Buffer.from('ref'), le(1), le(comment.length), comment]);
    const flac = Buffer.concat([Buffer.from('fLaC'), Buffer.from([0x84]), be(vorbis.length).subarray(1), vorbis]);
    const aiff = Buffer.concat([Buffer.from('FORM'), be(0), Buffer.from('AIFF'), Buffer.from('SSND'), be(3), Buffer.alloc(4), Buffer.from('ID3 '), be(id3.length), id3]);
    const wav = Buffer.concat([Buffer.from('RIFF'), le(0), Buffer.from('WAVE'), Buffer.from('data'), le(4), Buffer.alloc(4), Buffer.from('id3 '), le(id3.length), id3]);
    for (const [ext, bytes] of [['flac', flac], ['aiff', aiff], ['wav', wav]] as const) {
      expect(parseMarkers((await readSeratoMarkers(put(join(dir, `a.${ext}`), bytes)))!), ext).toEqual([cue(1, 2500, 'In')]);
    }
    expect(await readSeratoMarkers(join(dir, 'missing.mp3'))).toBeNull();
  });

  it('knows which disk a library belongs to', () => {
    expect(seratoRoot('/Users/dj/Music/_Serato_')).toBe('/');
    expect(seratoRoot('/Volumes/GIG/_Serato_')).toBe('/Volumes/GIG/');
    expect(seratoRoot('D:\\_Serato_')).toBe('D:/');
  });

  it('reads the database and nested crates, and imports them', async () => {
    const [a, b] = bare();
    const home = tmp();
    const dir = join(home, 'Music', '_Serato_');
    const row = (t: { path: string; title: string; artist: string; durationSec: number }): Buffer =>
      chunk('otrk', Buffer.concat([chunk('pfil', wide(t.path.slice(1))), chunk('tsng', wide(t.title)), chunk('tart', wide(t.artist)), chunk('tlen', wide(`${Math.floor(t.durationSec / 60)}:${String(t.durationSec % 60).padStart(2, '0')}.25`)), chunk('tbpm', wide('124.00')), chunk('uadd', Buffer.alloc(4))]));
    put(join(dir, 'database V2'), Buffer.concat([chunk('vrsn', wide('2.0/Serato Scratch LIVE Database')), row(a!), row(b!), row({ path: '/Users/dj/Music/new.mp3', title: 'New One', artist: 'Someone', durationSec: 200 })]));
    put(join(dir, 'Subcrates', 'House.crate'), buildCrate([a!.path.slice(1)]));
    put(join(dir, 'Subcrates', 'House%%Deep.crate'), buildCrate([b!.path.slice(1), 'Users/dj/Music/new.mp3']));
    expect(findDjLibraries({ home, volumeRoots: [join(home, 'none')] })).toMatchObject([{ app: 'serato', path: dir }]);

    const src = await openDjLibrary('serato', null, { home, volumeRoots: [join(home, 'none')] });
    expect(src.tracks).toHaveLength(3);
    expect(src.tracks[0]).toMatchObject({ path: seratoRoot(dir) + a!.path.slice(1), title: a!.title, bpm: 124, durationSec: a!.durationSec + 0.25 });
    expect(src.playlists).toMatchObject([{ name: 'House', children: [{ name: 'Deep' }] }]);

    src.loadCues = async (t) => (t.title === a!.title && t.artist === a!.artist ? [cue(0, 1000, 'Intro'), cue(1, 5000)] : []);
    const plan = await planConvertImport(lib, src, { folderName: 'Serato' });
    expect(plan).toMatchObject({ matched: 2, playlists: 2, cueTracks: 1 });
    expect(plan.notInLibrary.map((t) => t.title)).toEqual(['New One']);
    expect(plan.ops.filter((o) => o.op === 'setCue')).toMatchObject([{ trackId: a!.id, slot: 'A', timeMs: 1000, comment: 'Intro' }, { slot: 'B', timeMs: 5000 }]);
    await expect(planConvertImport(lib, src, { only: ['Nope'] })).rejects.toThrow(/No playlists called/);
  });

  it('writes crates as new files and never overwrites one', async () => {
    const home = tmp();
    const out = join(home, 'out');
    const playlist = lib.playlists().flatMap(function flat(p): typeof p[] { return p.kind === 'folder' ? (p.children ?? []).flatMap(flat) : [p]; }).find((p) => p.kind === 'playlist' && lib.playlistTracks(p.id).length)!;
    const plan = await planConvertExport(lib, 'serato', { playlistIds: [playlist.id], outDir: out, home });
    const first = await runConvertExport(lib, plan);
    const second = await runConvertExport(lib, plan);
    expect(first.files).toHaveLength(1);
    expect(first.files[0]).toContain(join(home, 'Music', '_Serato_', 'Subcrates'));
    expect(second.files[0]).toMatch(/ \(2\)\.crate$/);
    expect(parseCrate(readFileSync(first.files[0]!))).toEqual(lib.playlistTracks(playlist.id).filter((t) => t.path && t.source !== 'streaming').map((t) => t.path.slice(1)));
  });

  it('puts cues in copies of the MP3s and leaves the originals alone', async () => {
    const dir = tmp();
    copyFileSync(join(FIX, 'small', 'master.db'), join(dir, 'master.db'));
    const t = cued();
    const music = put(join(dir, 'music', 'song.mp3'), Buffer.from([0xff, 0xfb, 0x90, 0x00, 9, 9]));
    const before = readFileSync(music);
    const editor = new LibraryEditor({ dbPath: join(dir, 'master.db'), dataDir: dir, source: 'override' }, { dir: join(dir, 'c'), isRunning: async () => false });
    const plan = await editor.preview([{ op: 'relocateTrack', trackId: t.id, path: music }, { op: 'createPlaylist', name: 'One', trackIds: [t.id] }]);
    await editor.apply(plan.id);
    const mine = await RekordboxLibrary.openFile(join(dir, 'master.db'), dir);
    const ex = await planConvertExport(mine, 'serato', { playlistIds: [mine.findPlaylist('One')!.id], outDir: join(dir, 'out'), seratoCopies: true, home: dir });
    expect(ex.copies).toHaveLength(1);
    const r = await runConvertExport(mine, ex);
    expect(r).toMatchObject({ copied: 1, failed: [], withoutCues: [] });
    expect(readFileSync(music).equals(before)).toBe(true);
    const got = parseMarkers((await readSeratoMarkers(ex.copies[0]!.to))!);
    expect(got.length).toBeGreaterThan(0);
    expect(got.map((c) => c.timeMs).sort((a, b) => a - b)[0]).toBe(Math.min(...mine.cues(t.id).map((c) => c.timeMs)));
    expect(seratoRoot(dirname(ex.copies[0]!.to)) + parseCrate(readFileSync(r.files[0]!))[0]).toBe(fwd(ex.copies[0]!.to));
  });
});

describe('Traktor', () => {
  it('converts paths both ways on Mac and Windows', () => {
    for (const p of ['/Users/dj/Music/A & B.mp3', '/Volumes/GIG/Sets/x.wav']) {
      const l = traktorLocation(p, 'Macintosh HD');
      expect(traktorPath(l.volume, l.dir, l.file, 'darwin')).toBe(p);
    }
    const w = traktorLocation('C:\\Music\\Sub\\x.mp3');
    expect(w).toEqual({ volume: 'C:', dir: '/:Music/:Sub/:', file: 'x.mp3' });
    expect(traktorPath(w.volume, w.dir, w.file, 'win32')).toBe('C:/Music/Sub/x.mp3');
  });

  it('reads a collection: cues, loops, ratings, folders, and skips grid markers', () => {
    const nml = `<?xml version="1.0"?><NML VERSION="19"><COLLECTION ENTRIES="1"><ENTRY TITLE="Tr&amp;ck" ARTIST="Art">
      <LOCATION DIR="/:Users/:dj/:" FILE="a.mp3" VOLUME="Macintosh HD"></LOCATION><INFO GENRE="House" RANKING="204" RELEASE_DATE="2019/5/1" PLAYTIME="300"></INFO>
      <TEMPO BPM="124.0"></TEMPO><MUSICAL_KEY VALUE="21"></MUSICAL_KEY>
      <CUE_V2 NAME="AutoGrid" TYPE="4" START="52.1" LEN="0" HOTCUE="-1"/><CUE_V2 NAME="n.n." TYPE="0" START="1000.4" LEN="0" HOTCUE="0"/><CUE_V2 NAME="Lp" TYPE="5" START="2000" LEN="4000" HOTCUE="1"/></ENTRY></COLLECTION>
      <PLAYLISTS><NODE TYPE="FOLDER" NAME="$ROOT"><SUBNODES COUNT="1"><NODE TYPE="FOLDER" NAME="Gigs"><SUBNODES COUNT="1"><NODE TYPE="PLAYLIST" NAME="NYE"><PLAYLIST ENTRIES="1" TYPE="LIST"><ENTRY><PRIMARYKEY TYPE="TRACK" KEY="Macintosh HD/:Users/:dj/:a.mp3"/></ENTRY></PLAYLIST></NODE></SUBNODES></NODE></SUBNODES></NODE></PLAYLISTS></NML>`;
    const src = parseTraktorNml(nml, 'x', 'linux');
    expect(src.tracks[0]).toMatchObject({ title: 'Tr&ck', path: '/Users/dj/a.mp3', rating: 4, year: 2019, musicalKey: 'Am' });
    expect(src.tracks[0]!.cues).toEqual([cue(0, 1000.4), cue(1, 2000, 'Lp', 6000)]);
    expect(src.playlists).toMatchObject([{ name: 'Gigs', tracks: null, children: [{ name: 'NYE', tracks: [src.tracks[0]!.key] }] }]);
    expect(() => parseTraktorNml('<x/>')).toThrow(/not a Traktor/);
  });

  it('reads big collections full of escaped characters', () => {
    const entries = Array.from({ length: 6000 }, (_, i) => `<ENTRY TITLE="A &amp; B &quot;${i}&quot;" ARTIST="C &amp; D"><LOCATION DIR="/:m/:" FILE="${i}.mp3" VOLUME="C:"/></ENTRY>`).join('');
    const src = parseTraktorNml(`<NML VERSION="19"><COLLECTION>${entries}</COLLECTION></NML>`);
    expect(src.tracks).toHaveLength(6000);
    expect(src.tracks[5999]!.title).toBe('A & B "5999"');
  });

  it('exports a collection that reads back with the same playlists and cues', async () => {
    const dir = tmp();
    const plan = await planConvertExport(lib, 'traktor', { outDir: dir });
    const { files } = await runConvertExport(lib, plan);
    const back = await openDjLibrary('traktor', files[0]!);
    expect(back.tracks).toHaveLength(plan.tracks.length);
    const t = cued();
    const same = back.tracks.find((x) => x.path === t.path)!;
    expect(same).toMatchObject({ title: t.title, artist: t.artist, rating: t.rating });
    expect(same.cues.map((c) => Math.round(c.timeMs)).sort()).toEqual(lib.cues(t.id).map((c) => c.timeMs).sort());
    const again = await planConvertImport(lib, back, { cues: false });
    expect(again.matched).toBe(plan.tracks.length);
    expect(again.notInLibrary).toEqual([]);
  });
});

describe('Engine DJ', () => {
  const zip = (b: Buffer): Buffer => {
    const h = Buffer.alloc(4);
    h.writeUInt32BE(b.length);
    return Buffer.concat([h, deflateSync(b)]);
  };
  const dbl = (n: number, le = false): Buffer => {
    const b = Buffer.alloc(8);
    if (le) b.writeDoubleLE(n);
    else b.writeDoubleBE(n);
    return b;
  };
  const RATE = 44100;

  async function engineDb(path: string, trackPath: string, title: string): Promise<void> {
    const db = await MemoryDatabase.fromBytes(new Uint8Array(0), { writable: true });
    db.exec(`CREATE TABLE Information (id INTEGER, uuid TEXT); INSERT INTO Information VALUES (1,'me');
      CREATE TABLE Track (id INTEGER PRIMARY KEY, path TEXT, filename TEXT, title TEXT, artist TEXT, album TEXT, genre TEXT, comment TEXT, label TEXT, year INTEGER, rating INTEGER, bpmAnalyzed REAL, bpm INTEGER, length INTEGER, trackData BLOB, quickCues BLOB, loops BLOB);
      CREATE TABLE Playlist (id INTEGER PRIMARY KEY, title TEXT, parentListId INTEGER, nextListId INTEGER);
      CREATE TABLE PlaylistEntity (id INTEGER PRIMARY KEY, listId INTEGER, trackId INTEGER, databaseUuid TEXT, nextEntityId INTEGER);
      INSERT INTO Playlist VALUES (1,'Second',0,0),(2,'First',0,1),(3,'Inner',2,0);
      INSERT INTO PlaylistEntity VALUES (1,3,2,'me',0),(2,3,1,'me',1),(3,1,1,'other',0);`);
    const count = Buffer.alloc(8);
    count.writeBigInt64BE(2n);
    const slot = (name: string, at: number): Buffer => Buffer.concat([Buffer.from([name.length]), Buffer.from(name), dbl(at), Buffer.alloc(4)]);
    const cues = zip(Buffer.concat([count, slot('Hit', RATE * 10), slot('', -1), dbl(0), Buffer.alloc(9)]));
    const lc = Buffer.alloc(8);
    lc.writeBigInt64LE(1n);
    const loops = Buffer.concat([lc, Buffer.from([2]), Buffer.from('Lp'), dbl(RATE * 20, true), dbl(RATE * 24, true), Buffer.from([1, 1, 0, 0, 0, 0])]);
    db.run('INSERT INTO Track VALUES (1,?,?,?,?,NULL,NULL,NULL,NULL,2020,80,124,124,300,?,?,?)', [trackPath, 'x.mp3', title, 'Art', zip(Buffer.concat([dbl(RATE), Buffer.alloc(30)])), cues, loops] as never);
    db.run("INSERT INTO Track (id,path,title,artist,length) VALUES (2,'../Other/y.mp3','Y','Z',100)");
    put(path, db.export());
    db.close();
  }

  it('reads tracks, pads, loops and the order of playlists', async () => {
    const home = tmp();
    const m = join(home, 'Music', 'Engine Library', 'Database2', 'm.db');
    await engineDb(m, '../Tunes/x.mp3', 'Tune');
    const src = await openDjLibrary('engine', null, { home, volumeRoots: [join(home, 'none')] });
    expect(src.tracks).toHaveLength(2);
    expect(src.tracks[0]).toMatchObject({ path: join(home, 'Music', 'Tunes', 'x.mp3'), title: 'Tune', rating: 4, bpm: 124 });
    expect(src.tracks[0]!.cues).toEqual([cue(0, 10000, 'Hit'), cue(1, 20000, 'Lp', 24000)]);
    expect(src.playlists.map((p) => p.name)).toEqual(['First', 'Second']);
    expect(src.playlists[0]!.children[0]).toMatchObject({ name: 'Inner', tracks: ['1', '2'] });
    expect(src.notes[0]).toMatch(/another drive/);
    // The folder works as well as the file.
    expect((await openDjLibrary('engine', join(home, 'Music', 'Engine Library'))).tracks).toHaveLength(2);
    await expect(openDjLibrary('engine', put(join(home, 'bad.db'), 'hello'))).rejects.toThrow(/not an Engine DJ library/);
  });

  it('exports the XML Engine DJ imports, with grids', async () => {
    const dir = tmp();
    const plan = await planConvertExport(lib, 'engine', { outDir: dir });
    const { files } = await runConvertExport(lib, plan);
    const xml = readFileSync(files[0]!, 'utf8');
    expect(parseRekordboxXml(xml).collection).toBeGreaterThan(300);
    expect(xml).toContain('<POSITION_MARK');
  });
});

describe('shared import rules', () => {
  it('snaps to a beat only when it is within the encoder offset', () => {
    expect(snap(1026, [500, 1000, 1500])).toBe(1000);
    expect(snap(1200.4, [500, 1000, 1500])).toBe(1200);
    expect(snap(10, [])).toBe(10);
  });

  it('keeps existing cues, and hands unknown tracks to Rekordbox as XML', async () => {
    const t = cued();
    const fresh = { key: 'n', path: '/Users/dj/Music/ü & new.mp3', title: 'N <1>', artist: 'A', rating: 3, bpm: 120, durationSec: 200, cues: [] };
    const src = { app: 'traktor' as const, source: '', notes: [], tracks: [{ ...fresh, key: 'k', path: t.path, cues: [cue(0, 1)] }, fresh], playlists: [{ name: 'P', children: [], tracks: ['k', 'n'] }], loadCues: async () => [cue(2, 1500, 'Hi')] };
    const plan = await planConvertImport(lib, src);
    expect(plan).toMatchObject({ hadCues: 1, cueTracks: 0 });
    const { xml, playlists } = await foreignToXml(src, plan.notInLibrary);
    expect(playlists).toBe(1);
    expect(xml).toContain('Num="2"');
    const back = parseRekordboxXml(xml);
    expect(back.root.children[0]!.tracks).toMatchObject([{ title: 'N <1>', path: fresh.path }]);
  });

  it('says plainly when nothing is there', async () => {
    const home = tmp();
    const o = { home, volumeRoots: [home] };
    expect(findDjLibraries(o)).toEqual([]);
    for (const app of ['serato', 'traktor', 'engine'] as const) await expect(openDjLibrary(app, null, o)).rejects.toThrow(/library found/);
    expect(existsSync(join(home, 'Music'))).toBe(false);
    expect(readdirSync(home)).toEqual([]);
    expect(statSync(home).isDirectory()).toBe(true);
  });
});

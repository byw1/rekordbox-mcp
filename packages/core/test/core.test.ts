import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, beforeAll } from 'vitest';
import {
  decryptDatabase,
  harmonicMove,
  parseAnlz,
  parseKey,
  camelotCode,
  keyName,
  RekordboxLibrary,
  rekordboxPassphrase,
  SharedStore,
  exportM3u8,
  toSetTrack,
  tempoDistance,
} from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');

describe('sqlcipher', () => {
  it('derives the well-known Rekordbox passphrase', () => {
    expect(rekordboxPassphrase()).toMatch(/^402fd[0-9a-f]{59}$/);
  });

  it('decrypts a real SQLCipher 4 library into a plain SQLite image', () => {
    const res = decryptDatabase(readFileSync(join(FIX, 'small', 'master.db')));
    expect(Buffer.from(res.bytes.subarray(0, 15)).toString('latin1')).toBe('SQLite format 3');
    expect(res.pageCount).toBeGreaterThan(10);
    expect(res.walPages).toBe(0);
  });

  it('rejects a wrong key with a clear error', () => {
    expect(() => decryptDatabase(readFileSync(join(FIX, 'small', 'master.db')), null, 'nope')).toThrow(/unlock/);
  });
});

describe('keys', () => {
  it('parses classic, Camelot and Open Key notation', () => {
    expect(camelotCode(parseKey('Am'))).toBe('8A');
    expect(camelotCode(parseKey('F#m'))).toBe('11A');
    expect(camelotCode(parseKey('Dbm'))).toBe('12A');
    expect(camelotCode(parseKey('E♭'))).toBe('5B');
    expect(camelotCode(parseKey('8a'))).toBe('8A');
    expect(camelotCode(parseKey('1d'))).toBe('8B');
    expect(camelotCode(parseKey('1m'))).toBe('8A');
    expect(parseKey('')).toBeNull();
    expect(parseKey('H#')).toBeNull();
  });

  it('wraps Open Key 12m and treats sharp and flat minor aliases alike', () => {
    expect(camelotCode(parseKey('12m'))).toBe('7A');
    expect(camelotCode(parseKey('A# minor'))).toBe('3A');
    expect(camelotCode(parseKey('Bb min'))).toBe('3A');
  });

  it('round-trips every Camelot position through its musical name', () => {
    for (const letter of ['a', 'b']) {
      for (let number = 1; number <= 12; number++) {
        const key = parseKey(`${number}${letter}`);
        expect(camelotCode(parseKey(keyName(key)))).toBe(`${number}${letter.toUpperCase()}`);
      }
    }
  });

  it.each(['0A', '13d', '12m extra', 'C##', '   '])('rejects invalid key %j', (raw) => {
    expect(parseKey(raw)).toBeNull();
  });

  it('classifies harmonic moves', () => {
    expect(harmonicMove(parseKey('8A'), parseKey('8A'))).toBe('same');
    expect(harmonicMove(parseKey('12A'), parseKey('1A'))).toBe('adjacent');
    expect(harmonicMove(parseKey('8A'), parseKey('8B'))).toBe('relative');
    expect(harmonicMove(parseKey('8A'), parseKey('10A'))).toBe('energy-boost');
    expect(harmonicMove(parseKey('8A'), parseKey('3B'))).toBe('clash');
  });

  it('measures tempo distance with half/double time', () => {
    expect(tempoDistance(174, 87)).toBe(0);
    expect(tempoDistance(120, 126)).toBeCloseTo(5);
  });
});

describe('anlz', () => {
  it('reads beat grid, phrases and waveform from real analysis files', () => {
    const a = parseAnlz(readFileSync(join(FIX, 'anlz', 'ANLZ0000.DAT')), readFileSync(join(FIX, 'anlz', 'ANLZ0000.EXT')));
    // Expected values cross-checked with pyrekordbox
    expect(a.beats.length).toBe(368);
    expect(a.beats[0]).toEqual({ beat: 1, bpm: 128, timeMs: 25 });
    expect(a.mood).toBe('mid');
    expect(a.phrases.length).toBe(19);
    expect(a.phrases.slice(0, 4).map((p) => p.startBeat)).toEqual([1, 37, 73, 121]);
    expect(a.phrases[0]!.label).toBe('Chorus');
    expect(a.phrases[1]!.label).toBe('Verse 1');
    expect(a.phrases[0]!.startMs).toBe(25);
    expect(a.waveform.length).toBeGreaterThan(100);
    expect(Math.max(...a.waveform)).toBeLessThanOrEqual(1);
  });
});

describe('library', () => {
  let lib: RekordboxLibrary;
  beforeAll(async () => {
    lib = await RekordboxLibrary.openFile(join(FIX, 'small', 'master.db'));
  });

  it('loads tracks and hides deleted ones', () => {
    expect(lib.size).toBe(399);
    expect(lib.tracks.some((t) => t.title === 'Deleted Ghost')).toBe(false);
  });

  it('denormalises track fields', () => {
    const t = lib.track('1')!;
    expect(t).toMatchObject({ title: 'Glue', artist: 'Bicep', key: 'Am', camelot: '8A', bpm: 122, myTags: ['Peak time', 'Vocal'] });
    expect(t.dateAdded).toMatch(/^2024-\d\d-\d\d$/);
  });

  it('searches by text across fields, accent-insensitively', () => {
    const r = lib.search({ text: 'glue bicep' });
    expect(r.tracks[0]).toMatchObject({ title: expect.stringContaining('Glue'), artist: 'Bicep' });
    expect(r.tracks.some((t) => t.id === '1')).toBe(true);
    expect(lib.search({ text: 'cafe' }).total).toBe(lib.search({ artist: 'Café del Mar' }).total);
  });

  it('filters by BPM (with half/double time), key and rating', () => {
    const r = lib.search({ bpmMin: 120, bpmMax: 124, limit: 500 });
    expect(r.total).toBeGreaterThan(0);
    expect(r.tracks.every((t) => t.bpm >= 120 && t.bpm <= 124)).toBe(true);
    const hd = lib.search({ bpmMin: 84, bpmMax: 88, halfDouble: true, limit: 500 });
    expect(hd.tracks.every((t) => t.bpm >= 168 && t.bpm <= 176)).toBe(true);
    expect(lib.search({ key: '8A', limit: 500 }).tracks.every((t) => t.camelot === '8A')).toBe(true);
    const compat = lib.search({ compatibleWithKey: 'Am', limit: 500 }).tracks.map((t) => t.camelot);
    expect(new Set(compat)).toEqual(new Set(['8A', '7A', '9A', '8B']));
    expect(lib.search({ minRating: 5, limit: 500 }).tracks.every((t) => t.rating === 5)).toBe(true);
  });

  it('builds the playlist tree and reads playlist order', () => {
    const tree = lib.playlists();
    const gigs = tree.find((p) => p.name === 'Gigs')!;
    expect(gigs.kind).toBe('folder');
    expect(gigs.children!.map((c) => c.name)).toEqual(['Friday Warmup']);
    expect(lib.playlistTracks('11').map((t) => t.id)).toEqual(['5', '3', '9', '1']);
    expect(lib.findPlaylist('friday')!.id).toBe('11');
    expect(tree.find((p) => p.name === 'Top rated')!.kind).toBe('smart');
  });

  it('reads history and the last played track', () => {
    expect(lib.histories().map((h) => h.date)).toEqual(['2024-12-01', '2024-11-01']);
    expect(lib.lastPlayed()!.track.id).toBe('4');
  });

  it('reads hot cues, memory cues and loops', () => {
    const cues = lib.cues('1');
    expect(cues).toEqual([
      { kind: 'memory', slot: null, timeMs: 0, loopEndMs: null, comment: '', color: null },
      { kind: 'hot', slot: 'A', timeMs: 31000, loopEndMs: null, comment: 'Drop', color: null },
      { kind: 'hot', slot: 'D', timeMs: 62000, loopEndMs: 69800, comment: 'Loop', color: null },
    ]);
  });

  it('suggests harmonically and tempo-compatible next tracks', () => {
    const s = lib.suggestNext('1', { limit: 20 });
    expect(s.length).toBeGreaterThan(0);
    for (const x of s) {
      expect(x.tempoShiftPct).toBeLessThanOrEqual(6);
      expect(['same', 'adjacent', 'relative', 'energy-boost', 'diagonal']).toContain(x.keyMove);
    }
    expect(s[0]!.score).toBeGreaterThanOrEqual(s[s.length - 1]!.score);
  });

  it('plans a set without repeats', () => {
    const set = lib.planSet({ seedId: '1', length: 8 });
    expect(set[0]!.id).toBe('1');
    expect(new Set(set.map((t) => t.id)).size).toBe(set.length);
  });

  it('reports library health and stats', async () => {
    const h = await lib.health();
    expect(h.duplicates.some((d) => d.title === 'Glue')).toBe(true);
    expect(h.unanalysed.length).toBeGreaterThan(0);
    const s = lib.stats();
    expect(s.tracks).toBe(399);
    expect(s.historySessions).toBe(2);
  });

  it('runs read-only SQL and refuses writes', () => {
    const r = lib.query('SELECT COUNT(*) AS n FROM djmdContent');
    expect(r.columns).toEqual(['n']);
    expect(() => lib.query("UPDATE djmdContent SET Title='x'")).toThrow();
    expect(() => lib.query('DROP TABLE djmdContent')).toThrow();
    expect(() => lib.query('SELECT count(*) FROM djmdContent a, djmdContent b, djmdContent c, djmdContent d', [], { timeoutMs: 200 })).toThrow(/too long/);
  });

  it('is fast: search over the library in well under 10ms', () => {
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) lib.search({ text: 'night', bpmMin: 118, bpmMax: 130 });
    expect((performance.now() - t0) / 50).toBeLessThan(10);
  });
});

describe('WAL (Rekordbox open with unsaved checkpoints)', () => {
  it('applies committed WAL changes and ignores uncommitted ones', async () => {
    const lib = await RekordboxLibrary.openFile(join(FIX, 'wal', 'master.db'));
    expect(lib.track('1')!.title).toBe('Glue (WAL edit)');
    expect(lib.track('999999')!.title).toBe('Only In WAL');
    expect(lib.track('3')!.title).not.toBe('Uncommitted');
    expect(lib.stats().includesUncheckpointedChanges).toBe(true);
  });

  it('refresh() is a no-op when nothing changed', async () => {
    const lib = await RekordboxLibrary.openFile(join(FIX, 'small', 'master.db'));
    expect(await lib.refresh()).toBe(false);
  });
});

describe('shared store', () => {
  it('saves a set, makes it active and steps through it; exports m3u8', async () => {
    const lib = await RekordboxLibrary.openFile(join(FIX, 'small', 'master.db'));
    const dir = mkdtempSync(join(tmpdir(), 'rbc-'));
    const store = new SharedStore(dir);
    const set = await store.saveSet('Friday Warmup', lib.playlistTracks('11').map((t) => toSetTrack(t)));
    await store.setActive(set.id);
    expect((await store.getActive())!.set.tracks[0]!.id).toBe('5');
    expect((await store.step(+1))!.position).toBe(1);
    expect((await store.step(+10))!.position).toBe(3);
    expect((await store.listSets())[0]!.trackCount).toBe(4);
    expect(await store.getSet('../../etc/passwd')).toBeNull();
    const file = await exportM3u8(set, dir);
    expect(readFileSync(file, 'utf8')).toContain('#EXTM3U');
  });
});

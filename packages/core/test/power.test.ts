import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  anlzTags,
  audioFeatures,
  checkAnalysis,
  gridChecks,
  mashupPairs,
  nowPlaying,
  parseColourBands,
  parseKey,
  parseNaturalQuery,
  parseThreeBand,
  quickChecks,
  RekordboxLibrary,
  runNaturalQuery,
  similarTracks,
  stemKind,
  stemSections,
  stemVersions,
  taggedBpm,
  taggedKey,
  trackLoops,
  type Track,
} from '../src/index.js';
import { rewriteLibrary } from './helpers/synth.js';

const FIX = join(import.meta.dirname, 'fixtures');
const DAT = readFileSync(join(FIX, 'anlz', 'ANLZ0000.DAT'));
const EXT = readFileSync(join(FIX, 'anlz', 'ANLZ0000.EXT'));
const EX2 = readFileSync(join(FIX, 'usb', 'PIONEER', 'USBANLZ', 'P016', '0000875E', 'ANLZ0000.2EX'));

let n = 0;
function tr(p: Partial<Track> & { key?: string }): Track {
  const id = p.id ?? `p${++n}`;
  const key = p.key ?? '8A';
  const k = parseKey(key);
  return {
    id, title: p.title ?? `Track ${id}`, artist: p.artist ?? `Artist ${id}`, album: '', genre: p.genre ?? 'House', label: '', remixer: '',
    key, camelot: k ? `${k.number}${k.letter}` : null, bpm: p.bpm ?? 124, durationSec: p.durationSec ?? 360, rating: p.rating ?? 3, color: null,
    comment: p.comment ?? '', year: null, dateAdded: '2024-01-01', playCount: 0, path: p.path ?? `/m/${id}.mp3`, fileType: 'mp3',
    bitrate: 320, myTags: p.myTags ?? [], analysed: p.analysed ?? true, isSample: false, source: 'local', anlzPath: null, _key: k, _text: '', _smart: {} as Track['_smart'],
  };
}

/** A copy of the fixture EXT with the colour waveform pushed toward the lows (red) or highs (blue). */
function tintedExt(towards: 'low' | 'high'): Buffer {
  const b = Buffer.from(EXT);
  const t = anlzTags(b).find((x) => x.type === 'PWV5')!;
  const count = b.readUInt32BE(t.start + 16);
  for (let i = 0; i < count; i++) {
    const o = t.start + t.lenHeader + i * 2;
    const v = b.readUInt16BE(o);
    const h = v & 0x7c;
    const rgb = towards === 'low' ? (7 << 13) | (1 << 10) | (0 << 7) : (0 << 13) | (2 << 10) | (7 << 7);
    b.writeUInt16BE(rgb | h, o);
  }
  return b;
}

describe('analysis-file features', () => {
  it('reads the 3-band waveform (PWV6) from a Rekordbox 7 .2EX file', () => {
    const b = parseThreeBand(EX2)!;
    expect(b.source).toBe('3-band');
    expect(b.low.length).toBe(1200);
    expect(Math.max(...b.low, ...b.mid, ...b.high)).toBeCloseTo(1, 5);
    expect(b.low.some((v) => v > 0.1)).toBe(true);
  });

  it('folds the colour waveform (PWV5) into low/mid/high columns', () => {
    const b = parseColourBands(EXT)!;
    expect(b.source).toBe('colour');
    expect(b.low).toHaveLength(400);
    const lowHeavy = parseColourBands(tintedExt('low'))!;
    const highHeavy = parseColourBands(tintedExt('high'))!;
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    expect(sum(lowHeavy.low)).toBeGreaterThan(sum(lowHeavy.high));
    expect(sum(highHeavy.high)).toBeGreaterThan(sum(highHeavy.low));
  });

  it('turns the analysis into a feature vector', () => {
    const f = audioFeatures(DAT, EXT, null, 300)!;
    expect(f.loudness).toBeGreaterThan(0);
    expect(f.low! + f.mid! + f.high!).toBeCloseTo(1, 5);
    expect(f.bandSource).toBe('colour');
    expect(f.introShare).toBeGreaterThanOrEqual(0);
    expect(f.mood).not.toBeUndefined();
    expect(audioFeatures(null, null, null, 300)).toBeNull();
  });
});

describe('misanalysis checks', () => {
  it('spots half/double-time BPMs for the genre', () => {
    const issues = quickChecks(tr({ genre: 'Drum & Bass', bpm: 87 }));
    expect(issues.find((i) => i.kind === 'bpm-octave')?.suggestion).toBe('174 BPM');
    expect(quickChecks(tr({ genre: 'Techno', bpm: 66 })).some((i) => i.kind === 'bpm-octave')).toBe(true);
    expect(quickChecks(tr({ genre: 'House', bpm: 124 }))).toEqual([]);
  });

  it('reads keys and tempos written by other tools', () => {
    expect(taggedKey('8A - Energy 6')).toBe('8A');
    expect(taggedKey('1A - 128 - Energy 7')).toBe('1A');
    expect(taggedKey('Track Name [Am]')).toBe('8A');
    expect(taggedKey('Key: F#m')).toBe('11A');
    expect(taggedKey('Banging tune')).toBeNull();
    expect(taggedBpm('128 BPM')).toBe(128);
    expect(taggedBpm('my_track_[124].mp3')).toBe(124);
    expect(taggedBpm('Mixed 2019')).toBeNull();
  });

  it('flags keys that disagree with a Mixed In Key comment, and fractional electronic tempos', () => {
    const t = tr({ key: '8A', comment: '5A - Energy 7', bpm: 127.43, genre: 'Tech House' });
    const kinds = quickChecks(t).map((i) => i.kind);
    expect(kinds).toContain('key-tag-mismatch');
    expect(kinds).toContain('bpm-fraction');
    expect(quickChecks(tr({ key: '', analysed: true })).map((i) => i.kind)).toContain('key-missing');
    expect(quickChecks(tr({ bpm: 0, analysed: false })).map((i) => i.kind)).toEqual(['not-analysed']);
  });

  it('flags drifting grids and grids that disagree with the stored BPM', () => {
    const steady = Array.from({ length: 64 }, (_, i) => ({ beat: (i % 4) + 1, bpm: 124, timeMs: i * 484 }));
    const drifting = steady.map((b, i) => ({ ...b, bpm: 124 + (i % 5) * 0.6 }));
    expect(gridChecks(tr({ bpm: 124 }), steady)).toEqual([]);
    expect(gridChecks(tr({ bpm: 124, genre: 'Techno' }), drifting).map((i) => i.kind)).toContain('grid-drift');
    expect(gridChecks(tr({ bpm: 126 }), steady).map((i) => i.kind)).toContain('grid-bpm-mismatch');
    // A real fixed-tempo grid passes.
    const fixtureBeats = audioFeatures(DAT, EXT, null, 300)!;
    expect(fixtureBeats.tempoDrift).toBeLessThan(0.5);
  });
});

describe('stems and loops', () => {
  it('recognises stem versions and pairs them with the original', () => {
    expect(stemKind({ title: 'Glue (Acapella)', path: '/a.mp3' })).toBe('acapella');
    expect(stemKind({ title: 'Glue (Instrumental Mix)', path: '/a.mp3' })).toBe('instrumental');
    expect(stemKind({ title: 'Glue', path: '/x/Glue.stem.mp4' })).toBe('stem-file');
    expect(stemKind({ title: 'Glue (Original Mix)', path: '/a.mp3' })).toBeNull();
    const orig = tr({ id: 'o', artist: 'Bicep', title: 'Glue (Original Mix)' });
    const aca = tr({ id: 'a', artist: 'Bicep', title: 'Glue (Acapella)' });
    const groups = stemVersions([orig, aca, tr({ id: 'z' })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.original?.id).toBe('o');
    expect(groups[0]!.versions.map((v) => v.track.id)).toEqual(['a']);
  });

  it('suggests mashups by key and tempo', () => {
    const aca = tr({ id: 'va', title: 'Vox (Acapella)', key: '8A', bpm: 124 });
    const good = tr({ id: 'g', key: '9A', bpm: 125 });
    const inst = tr({ id: 'i', title: 'Beat (Instrumental)', key: '8A', bpm: 124 });
    const clash = tr({ id: 'c', key: '3B', bpm: 124 });
    const fast = tr({ id: 'f', key: '8A', bpm: 140 });
    const pairs = mashupPairs([aca, good, inst, clash, fast]);
    expect(pairs.map((p) => p.bed.id)).toEqual(['i', 'g']);
  });

  it('finds where the bass drops out', () => {
    const lowOn = Array.from({ length: 100 }, (_, i) => (i >= 40 && i < 60 ? 0.02 : 0.8));
    const sections = stemSections({ source: '3-band', low: lowOn, mid: lowOn.map(() => 0.6), high: lowOn.map(() => 0.5) }, 300);
    const nb = sections.find((s) => s.kind === 'no-bass')!;
    expect(nb.startMs).toBe(120_000);
    expect(nb.endMs).toBe(180_000);
  });
});

describe('natural-language queries', () => {
  const vocab = { genres: ['Techno', 'Tech House', 'House'], myTags: ['Peak time', 'Vocal'], artists: ['Bicep'], labels: ['Ninja Tune'], playlists: ['Bangers'] };
  const today = new Date('2026-12-16T12:00:00Z');

  it('reads a DJ-style request', () => {
    const { filters: f, understood } = parseNaturalQuery('dark techno 124-128, 8A, never played out, 4+ stars, added this year', vocab, today);
    expect(f).toMatchObject({ bpmMin: 124, bpmMax: 128, keys: ['8A'], scale: 'A', neverPlayedOut: true, ratingMin: 4, addedAfter: '2026-01-01', genres: ['Techno'] });
    expect(f.text).toBeUndefined();
    expect(understood.length).toBeGreaterThanOrEqual(6);
  });

  it('handles keys, energy, decades, playlists and artists', () => {
    expect([...parseNaturalQuery('compatible with 8A', vocab, today).filters.keys!].sort()).toEqual(['7A', '8A', '8B', '9A']);
    expect(parseNaturalQuery('peak time bangers', vocab, today).filters.energyMin).toBe(7.5);
    expect(parseNaturalQuery('tech house from the 90s by Bicep', vocab, today).filters).toMatchObject({ genres: ['Tech House'], artists: ['Bicep'], yearMin: 1990, yearMax: 1999 });
    expect(parseNaturalQuery('stuff not in any playlist', vocab, today).filters.notInPlaylist).toBe(true);
    expect(parseNaturalQuery('not played in 6 months', vocab, today).filters.notPlayedSince).toBe('2026-06-19');
    expect(parseNaturalQuery('in A minor around 125 bpm', vocab, today).filters).toMatchObject({ keys: ['8A'], bpmMin: 122, bpmMax: 128 });
    expect(parseNaturalQuery('red tracks', vocab, today).filters.color).toBe('red');
    expect(parseNaturalQuery('energy 7+', vocab, today).filters.energyMin).toBe(7);
  });
});

describe('on a library with analysis files', () => {
  let dir: string;
  let lib: RekordboxLibrary;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'rbc-power-'));
    const db = await rewriteLibrary(join(FIX, 'small', 'master.db'), (d) => {
      // Tonight's session: track 4 was logged 2 minutes ago.
      d.run("UPDATE djmdSongHistory SET created_at = ? WHERE ID = 'b3'", [new Date(Date.now() - 120_000).toISOString().replace('T', ' ').replace('Z', ' +00:00')]);
      d.run("UPDATE djmdContent SET Length = 400 WHERE ID = '4'");
      d.run("UPDATE djmdContent SET Title = 'Glue (Acapella)' WHERE ID = '6'");
    }, { dir });
    // Analysis files: tracks 1, 3 and 5 sound the same; 7 is bass-heavy; 9 is bright.
    const put = (id: number, ext: Buffer) => {
      const d = join(dir, 'share', 'PIONEER', 'USBANLZ', String(id).padStart(3, '0'), 'x');
      mkdirSync(d, { recursive: true });
      copyFileSync(join(FIX, 'anlz', 'ANLZ0000.DAT'), join(d, 'ANLZ0000.DAT'));
      writeFileSync(join(d, 'ANLZ0000.EXT'), ext);
    };
    put(1, EXT);
    put(3, EXT);
    put(5, EXT);
    put(7, tintedExt('low'));
    put(9, tintedExt('high'));
    lib = await RekordboxLibrary.openFile(db, dir);
  });

  it('similar_tracks ranks tracks with the same sound first', async () => {
    const r = await similarTracks(lib, '1', { tagWeight: 0 });
    expect(r.analysed).toBe(4);
    expect(r.results.slice(0, 2).map((s) => s.track.id).sort()).toEqual(['3', '5']);
    expect(r.results[0]!.soundMatch).toBeGreaterThan(r.results[3]!.soundMatch);
  });

  it('falls back to tags when the seed has no analysis', async () => {
    const r = await similarTracks(lib, '2', { limit: 5 });
    expect(r.note).toMatch(/tags only/);
    expect(r.results.length).toBeGreaterThan(0);
  });

  it('checks the whole library, deep', async () => {
    const r = await checkAnalysis(lib, undefined, { deep: true });
    expect(r.checked).toBeGreaterThan(300);
    expect(r.deepChecked).toBe(5);
    expect(r.issues.length).toBeGreaterThan(0);
    const rank = { high: 0, medium: 1, low: 2 };
    expect(r.issues.map((i) => rank[i.severity])).toEqual([...r.issues.map((i) => rank[i.severity])].sort());
  });

  it('lists saved loops with their length in beats', () => {
    const loops = trackLoops(lib, '1');
    expect(loops).toHaveLength(1);
    expect(loops[0]).toMatchObject({ slot: 'D', startMs: 62000, endMs: 69800 });
    expect(loops[0]!.beats).toBe(16); // 7.8 s at 122 BPM ≈ 15.9 beats, snapped to 16
  });

  it('answers plain-English queries on the real index', () => {
    const r = runNaturalQuery(lib, 'Glue', { today: new Date('2026-12-16') });
    expect(r.tracks.map((t) => t.title)).toContain('Glue');
    const never = runNaturalQuery(lib, 'never played out house');
    expect(never.tracks.every((t) => !['1', '2', '3', '7', '8', '4'].includes(t.id))).toBe(true);
    const nonsense = runNaturalQuery(lib, 'house zzqqxx');
    expect(nonsense.ignored).toEqual(['zzqqxx']);
    expect(nonsense.total).toBeGreaterThan(0);
  });

  it('now playing: the last history entry, time left and fresh suggestions', async () => {
    const np = await nowPlaying(lib, { now: Date.now() });
    expect(np.track?.id).toBe('4');
    expect(np.phase).toBe('playing');
    // logged 120 s ago, 30 s after it started → 150 s in, 250 s left
    expect(np.remainingSec).toBeGreaterThan(240);
    expect(np.remainingSec).toBeLessThan(260);
    expect(np.suggestions.every((s) => !['7', '8', '4'].includes(s.track.id))).toBe(true);
    expect(np.say).toMatch(/left/);
    const later = await nowPlaying(lib, { now: Date.now() + 3600_000 });
    expect(later.phase).toBe('over');
    expect(later.suggestions).toEqual([]);
  });
});

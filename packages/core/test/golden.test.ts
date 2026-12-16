/**
 * Golden tests: the same synthetic collection stored in four library layouts
 * (see scripts/make_golden_fixtures.py) must read back exactly as recorded in
 * test/golden/<profile>.json, and the layouts must agree with each other.
 *
 * Update the snapshots on purpose with: npx vitest run golden -u
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RekordboxLibrary, type PublicTrack } from '../src/index.js';

const DIR = join(import.meta.dirname, 'fixtures', 'golden');
export const PROFILES = ['rb6-early', 'rb6', 'rb7.0', 'rb7.3-wal'] as const;
type Profile = (typeof PROFILES)[number];

const round = (n: number, d = 3): number => Math.round(n * 10 ** d) / 10 ** d;

/** Everything a user can see through the core API, in a stable, OS-neutral shape. */
export function digest(lib: RekordboxLibrary) {
  const { dbPath, loadedAt, loadMs, ...stats } = lib.stats();
  void dbPath; void loadedAt; void loadMs;
  const track = (t: PublicTrack) => ({
    ...t,
    path: t.path.replace(/\\/g, '/'),
    comment: t.comment.length > 80 ? `${t.comment.slice(0, 40)}…(${t.comment.length} chars)` : t.comment,
  });
  const ids = (list: Array<{ id: string }>) => list.map((t) => t.id);
  const tracks = lib.search({ includeSamples: true, limit: 10_000, sort: 'title' }).tracks;
  return {
    stats,
    tracks: [...tracks].sort((a, b) => Number(a.id) - Number(b.id)).map(track),
    playlists: lib.playlists(),
    playlistTracks: Object.fromEntries(lib.playlistList().map((p) => [p.name, ids(lib.playlistTracks(p.id))])),
    histories: lib.histories().map((h) => ({ ...h, tracks: ids(lib.historyTracks(h.id)) })),
    cues: { '1': lib.cues('1'), '3': lib.cues('3'), '2': lib.cues('2') },
    searches: {
      glue: ids(lib.search({ text: 'glue' }).tracks),
      'bicep - glue': ids(lib.search({ text: 'Bicep - Glue', limit: 3 }).tracks),
      japanese: ids(lib.search({ text: '戦場' }).tracks),
      accents: ids(lib.search({ text: 'cafe combining' }).tracks),
      house120: lib.search({ genre: 'house', bpmMin: 120, bpmMax: 126 }).total,
      compatAm: lib.search({ compatibleWithKey: '8A' }).total,
      halfDouble: lib.search({ bpmMin: 170, bpmMax: 176, halfDouble: true }).total,
      peakTime: ids(lib.search({ myTag: 'peak time' }).tracks),
      streaming: lib.allTracks().filter((t) => t.source === 'streaming').map((t) => t.id),
      samples: lib.allTracks().filter((t) => t.isSample).length,
    },
    findTrack: { glue: lib.findTrack('Glue')?.id ?? null, missing: lib.findTrack('zzzz nothing') ?? null },
    suggestNext: lib.suggestNext('1', { limit: 5 }).map((s) => ({ id: s.track.id, score: round(s.score), move: s.keyMove, shift: round(s.tempoShiftPct, 2) })),
    planSet: ids(lib.planSet({ seedId: '1', length: 6 })),
    lastPlayed: lib.lastPlayed()?.track.id ?? null,
    playlistsContaining1: lib.playlistsContaining('1').map((p) => p.name),
  };
}

const libs = new Map<Profile, RekordboxLibrary>();

beforeAll(async () => {
  for (const p of PROFILES) libs.set(p, await RekordboxLibrary.openFile(join(DIR, p, 'master.db')));
});
afterAll(() => {
  for (const l of libs.values()) l.close();
});

describe.each(PROFILES)('golden library %s', (profile) => {
  it('reads back exactly as recorded', async () => {
    await expect(JSON.stringify(digest(libs.get(profile)!), null, 1) + '\n').toMatchFileSnapshot(join('golden', `${profile}.json`));
  });

  it('never shows deleted or uncommitted data', () => {
    const lib = libs.get(profile)!;
    const titles = lib.allTracks().map((t) => t.title);
    expect(titles).not.toContain('Deleted Ghost');
    expect(titles).not.toContain('Uncommitted');
    expect(lib.playlistList().map((p) => p.name)).not.toContain('Deleted list');
    expect(lib.cues('1').map((c) => c.comment)).not.toContain('deleted');
  });

  it('survives awkward rows', () => {
    const lib = libs.get(profile)!;
    expect(lib.track('5')).toBeDefined(); // blank title/artist/key/BPM
    expect(lib.track('9')!.rating).toBe(4); // 0–255 rating normalised
    expect(lib.track('11')!.camelot).toBeNull(); // dangling KeyID
    expect(lib.track('12')!.artist).toBe(''); // dangling ArtistID
    expect(lib.findPlaylist('Broken smart list')).toBeDefined();
    expect(lib.playlistTracks('12').every((t) => t.title !== 'Deleted Ghost')).toBe(true);
    expect(() => lib.query('SELECT COUNT(*) FROM djmdContent')).not.toThrow();
  });
});

describe('golden libraries agree across versions', () => {
  const core = (lib: RekordboxLibrary) =>
    lib
      .search({ includeSamples: true, limit: 10_000 })
      .tracks.filter((t) => t.id !== '999999')
      .map((t) => ({ id: t.id, title: t.id === '1' ? 'Glue' : t.title, artist: t.artist, bpm: t.bpm, key: t.camelot, genre: t.genre, durationSec: t.durationSec, playCount: t.playCount }))
      .sort((a, b) => a.id.localeCompare(b.id));

  it('every layout yields the same core track data', () => {
    const base = core(libs.get('rb6')!);
    for (const p of PROFILES) expect(core(libs.get(p)!), p).toEqual(base);
  });

  it('every layout yields the same playlists and history', () => {
    const shape = (lib: RekordboxLibrary) => ({
      lists: lib.playlistList().filter((p) => p.kind !== 'smart').map((p) => `${p.name}:${lib.playlistTracks(p.id).map((t) => t.id).filter((id) => id !== '999999').join(',')}`),
      history: lib.histories().map((h) => `${h.name}:${lib.historyTracks(h.id).map((t) => t.id).join(',')}`),
    });
    const base = shape(libs.get('rb6')!);
    for (const p of PROFILES) expect(shape(libs.get(p)!), p).toEqual(base);
  });

  it('WAL layout shows committed WAL changes', () => {
    const lib = libs.get('rb7.3-wal')!;
    expect(lib.track('1')!.title).toBe('Glue (WAL edit)');
    expect(lib.track('999999')!.title).toBe('Only In WAL');
    expect(lib.stats().includesUncheckpointedChanges).toBe(true);
    expect(lib.playlistTracks(lib.findPlaylist('Empty')!.id).map((t) => t.id)).toEqual(['999999']);
  });

  it('reports the database version it found', () => {
    expect(libs.get('rb6')!.stats().rekordboxDbVersion).toBe('6000');
    expect(libs.get('rb7.0')!.stats().rekordboxDbVersion).toBe('7000');
  });
});

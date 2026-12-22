import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chooseLibrary,
  demoRequested,
  demoStateFor,
  ensureDemoLibrary,
  isDemoLibrary,
  LibraryEditor,
  RekordboxLibrary,
  SharedStore,
  similarTracks,
  type SetTrack,
} from '../src/index.js';

const song: SetTrack = { id: '1', title: 'A', artist: 'B', bpm: 120, key: 'Am', camelot: '8A', durationSec: 300, path: '/x.mp3' };

describe('demo mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rbc-demo-'));
  let db: string;
  let lib: RekordboxLibrary;

  beforeAll(async () => {
    db = await ensureDemoLibrary({ dir });
    lib = await RekordboxLibrary.openFile(db);
  });
  afterAll(() => {
    lib?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads RBC_DEMO the way people write it', () => {
    for (const on of ['1', 'true', 'YES', ' on ']) expect(demoRequested(on)).toBe(true);
    for (const off of [undefined, '', '0', 'false', '${user_config.demo}']) expect(demoRequested(off)).toBe(false);
  });

  it('builds a library that looks current, with gigs, cues and playlists', () => {
    expect(isDemoLibrary(db)).toBe(true);
    expect(lib.tracks).toHaveLength(401);
    expect(lib.histories()).toHaveLength(12);
    const today = new Date().toISOString().slice(0, 10);
    expect(lib.tracks.every((t) => t.dateAdded! <= today)).toBe(true);
    const daysSinceGig = (Date.now() - Date.parse(lib.histories()[0]!.date!)) / 86_400_000;
    expect(daysSinceGig).toBeLessThan(16);
  });

  it('has analysis files the readers accept: beat grid, phrases, waveform and matching cues', async () => {
    const t = lib.tracks.find((x) => x.analysed && lib.cues(x.id).some((c) => c.slot === 'B'))!;
    const a = (await lib.analysis(t.id))!;
    expect(a.waveform).toHaveLength(400);
    expect(a.beats[1]!.timeMs).toBeCloseTo(60_000 / t.bpm, -1);
    expect(a.phrases[0]!.label).toBe('Intro');
    expect(a.phrases.at(-1)!.label).toBe('Outro');
    // The "Drop" hot cue sits where the chorus starts.
    const drop = lib.cues(t.id).find((c) => c.slot === 'B')!;
    expect(Math.abs(a.phrases.find((p) => p.label === 'Chorus')!.startMs! - drop.timeMs)).toBeLessThan(5);
  });

  it('"sounds like" groups made-up tracks by how their genre sounds', async () => {
    const seed = lib.tracks.find((t) => t.genre === 'Techno' && t.analysed)!;
    const r = await similarTracks(lib, seed.id, { limit: 5, tagWeight: 0 });
    expect(r.results).toHaveLength(5);
  });

  it('has a few missing files for the clean-up tools, not hundreds', async () => {
    const h = await lib.health({ checkFiles: true });
    expect(h.missingFiles).toHaveLength(4);
    expect(h.duplicates.length).toBeGreaterThan(0);
  });

  it('can be edited and undone, with its history kept apart, and reset', async () => {
    const editor = new LibraryEditor(lib.location, { dir: demoStateFor(db), isRunning: async () => false });
    const plan = await editor.preview([{ op: 'createPlaylist', name: 'Try me', trackIds: ['1', '2'] }]);
    await editor.apply(plan.id);
    await lib.refresh();
    expect(lib.findPlaylist('Try me')).toBeTruthy();
    expect(existsSync(join(dir, 'demo', 'state', 'edit-history.json'))).toBe(true);
    expect(existsSync(join(dir, 'edit-history.json'))).toBe(false);

    expect(await ensureDemoLibrary({ dir })).toBe(db); // kept as the DJ left it
    await lib.refresh();
    expect(lib.findPlaylist('Try me')).toBeTruthy();
    await ensureDemoLibrary({ dir, reset: true });
    await lib.refresh();
    expect(lib.findPlaylist('Try me')).toBeUndefined();
    expect(existsSync(join(dir, 'demo', 'state', 'edit-history.json'))).toBe(false);
  });

  it('keeps sets made with the demo out of the real saved sets', async () => {
    const store = new SharedStore(dir);
    const real = await store.saveSet('Real', [song]);
    await store.setActive(real.id);
    await chooseLibrary(db, dir);
    expect(await store.listSets()).toEqual([]);
    expect(await store.getActive()).toBeNull();
    await store.saveSet('Pretend', [song]);
    await chooseLibrary(null, dir);
    expect((await store.listSets()).map((s) => s.name)).toEqual(['Real']);
    expect((await store.getActive())!.setId).toBe(real.id);
  });
});

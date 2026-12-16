import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSampleLibrary, RekordboxLibrary } from '../src/index.js';

const TEMPLATE = join(import.meta.dirname, 'fixtures', 'small', 'master.db');

describe('sample library generator', () => {
  it('builds an encrypted library the reader opens, with coherent data', async () => {
    const res = await buildSampleLibrary(readFileSync(TEMPLATE), { tracks: 300, gigs: 4, seed: 1 });
    const dir = mkdtempSync(join(tmpdir(), 'rbc-sample-'));
    writeFileSync(join(dir, 'master.db'), res.bytes);
    const lib = await RekordboxLibrary.openFile(join(dir, 'master.db'));
    // 300 generated + 1 duplicate; the deleted ghost is hidden
    expect(lib.tracks.length).toBe(301);
    expect(lib.tracks.some((t) => t.title === 'Deleted Ghost')).toBe(false);
    const dnb = lib.tracks.filter((t) => t.genre === 'Drum & Bass');
    expect(dnb.every((t) => t.bpm >= 170 && t.bpm <= 176)).toBe(true);
    expect(lib.tracks.every((t) => t.camelot)).toBe(true);
    expect(lib.histories().length).toBe(4);
    expect(lib.tracks.some((t) => t.myTags.includes('Peak time'))).toBe(true);
    expect(res.stats.cues).toBeGreaterThan(0);
  });

  it('is deterministic for a seed', async () => {
    const tpl = readFileSync(TEMPLATE);
    const a = await buildSampleLibrary(tpl, { tracks: 80, seed: 3 });
    const b = await buildSampleLibrary(tpl, { tracks: 80, seed: 3 });
    const open = async (bytes: Buffer) => {
      const dir = mkdtempSync(join(tmpdir(), 'rbc-sample-'));
      writeFileSync(join(dir, 'master.db'), bytes);
      return (await RekordboxLibrary.openFile(join(dir, 'master.db'))).tracks.map((t) => `${t.title}|${t.bpm}|${t.key}`);
    };
    expect(await open(a.bytes)).toEqual(await open(b.bytes));
  });
});

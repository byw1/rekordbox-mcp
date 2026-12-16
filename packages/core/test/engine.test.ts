/**
 * The fast paths (snapshot cache, WAL-only refresh, word index, mix index) must
 * give exactly the answers the plain, slow way gives.
 */
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decryptDatabase,
  editDistance,
  harmonicMove,
  harmonicScore,
  normalise,
  RekordboxLibrary,
  tempoDistance,
  toPublic,
  type Track,
} from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');
const SMALL = join(FIX, 'small', 'master.db');
const WAL_LIB = join(FIX, 'golden', 'rb7.3-wal');

const open: RekordboxLibrary[] = [];
/** Closes every library, after letting background cache writes finish (before temp folders are removed). */
async function closeAll(): Promise<void> {
  while (open.length) {
    const l = open.pop()!;
    await l.whenIdle();
    l.close();
  }
}
afterEach(closeAll);
async function lib(path: string, opts: Parameters<typeof RekordboxLibrary.openFile>[2] = {}): Promise<RekordboxLibrary> {
  const l = await RekordboxLibrary.openFile(path, undefined, opts);
  open.push(l);
  return l;
}
/** The cache is written in the background after a load. */
async function waitForCache(dir: string): Promise<void> {
  for (let i = 0; i < 250; i++) {
    if (existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.v8'))) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('cache was never written');
}
const plain = (l: RekordboxLibrary) => ({
  tracks: l.allTracks().map(toPublic),
  playlists: l.playlistList(),
  histories: l.histories().map((h) => ({ ...h, tracks: l.historyTracks(h.id).map((t) => t.id) })),
  cues: l.allTracks().map((t) => l.cues(t.id)),
  lastPlayedAt: l.lastPlayedAt(),
});

describe('decrypt reuse', () => {
  it('decrypting only the WAL on top of a kept main file gives the same image', () => {
    const db = readFileSync(join(WAL_LIB, 'master.db'));
    const wal = readFileSync(join(WAL_LIB, 'master.db-wal'));
    const full = decryptDatabase(db, wal);
    const base = decryptDatabase(db, null, undefined, { keepPlainMain: true });
    expect(base.plainMain).toBeDefined();
    const again = decryptDatabase(null as unknown as Buffer, wal, undefined, { plainMain: base.plainMain });
    expect(full.walPages).toBeGreaterThan(0);
    expect(again.walPages).toBe(full.walPages);
    expect(Buffer.from(again.bytes).equals(Buffer.from(full.bytes))).toBe(true);
  });
});

describe('snapshot cache', () => {
  it('reopens from the cache with identical data, and raw SQL still works', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'rbc-cache-'));
    try {
      const first = await lib(SMALL, { cacheDir });
      expect(first.lastLoad?.mode).toBe('full');
      await waitForCache(cacheDir);
      const second = await lib(SMALL, { cacheDir });
      expect(second.lastLoad?.mode).toBe('cache');
      expect(plain(second)).toEqual(plain(first));
      expect(second.stats().tracks).toBe(first.stats().tracks);
      expect(() => second.query('SELECT 1')).toThrow(/ready/);
      await second.ready();
      expect(second.query('SELECT COUNT(*) FROM djmdContent').rows[0]![0]).toBe(first.query('SELECT COUNT(*) FROM djmdContent').rows[0]![0]);
    } finally {
      await closeAll();
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('ignores a cache that no longer matches the file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-cache-'));
    try {
      const db = join(dir, 'master.db');
      copyFileSync(SMALL, db);
      await lib(db, { cacheDir: join(dir, 'cache') });
      await waitForCache(join(dir, 'cache'));
      utimesSync(db, new Date(), new Date(Date.now() + 5000));
      const again = await lib(db, { cacheDir: join(dir, 'cache') });
      expect(again.lastLoad?.mode).toBe('full');
      expect(again.lastLoad?.reused).toBe(again.size); // nothing actually changed, so every track is reused
    } finally {
      await closeAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('incremental refresh', () => {
  it('when only the WAL changes, decrypts just the WAL and matches a fresh open', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-wal-'));
    try {
      const db = join(dir, 'master.db');
      copyFileSync(join(WAL_LIB, 'master.db'), db);
      const l = await lib(db);
      const before = l.allTracks();
      // Rekordbox writes new changes to the WAL
      copyFileSync(join(WAL_LIB, 'master.db-wal'), db + '-wal');
      expect(await l.refresh()).toBe(true);
      expect(l.lastLoad?.mode).toBe('wal');
      expect(l.lastLoad!.reused).toBeGreaterThan(0);
      // unchanged tracks are the very same objects
      expect(l.allTracks().filter((t) => before.includes(t)).length).toBe(l.lastLoad!.reused);
      const fresh = await lib(db);
      expect(plain(l)).toEqual(plain(fresh));
      expect(l.stats().includesUncheckpointedChanges).toBe(true);
      expect(await l.refresh()).toBe(false);
    } finally {
      await closeAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('search index', () => {
  it('edit distance counts swaps as one typo', () => {
    expect(editDistance('deadmua', 'deadmau', 2)).toBe(1);
    expect(editDistance('bicpe', 'bicep', 1)).toBe(1);
    expect(editDistance('glue', 'house', 1)).toBe(2);
  });

  it('finds tracks despite typos and says what it corrected', async () => {
    const l = await lib(SMALL);
    const exact = l.search({ text: 'Bicep - Glue' });
    expect(exact.tracks[0]?.title).toBe('Glue');
    expect(exact.corrected).toBeUndefined();
    const typo = l.search({ text: 'Bicpe - Glue' });
    expect(typo.corrected).toEqual({ bicpe: 'bicep' });
    expect(typo.tracks[0]?.id).toBe(exact.tracks[0]?.id);
    // a cut-off word with a typo still finds the longer word
    expect(l.search({ text: 'bice' }).total).toBeGreaterThan(0);
    expect(l.search({ text: 'bicpe', fuzzy: false }).total).toBe(0);
  });

  it('gives the same results as scanning every track', async () => {
    const l = await lib(SMALL);
    const scan = (text: string) => {
      const toks = normalise(text).split(/[\s\-–—_,]+/).filter(Boolean);
      return l.allTracks().filter((t) => !t.isSample && toks.every((k) => t._text.includes(k))).length;
    };
    for (const q of ['glue', 'baby', 'ba dr', 'afro house', 'echo - neon', 'e', 'zzz']) {
      expect(l.search({ text: q, fuzzy: false, limit: 1 }).total).toBe(scan(q));
    }
  });
});

describe('mix index', () => {
  /** The original brute-force ranking. */
  function reference(l: RekordboxLibrary, from: Track, maxShift: number, energy?: 'up' | 'down' | 'same') {
    const out: Array<{ id: string; score: number }> = [];
    for (const t of l.allTracks()) {
      if (t.id === from.id || t.isSample || !t.bpm) continue;
      const shift = tempoDistance(from.bpm, t.bpm);
      if (shift > maxShift) continue;
      const h = harmonicScore(from._key, t._key);
      if (h === 0) continue;
      let score = h * 0.6 + (1 - shift / maxShift) * 0.3 + (t.rating / 5) * 0.1;
      if (from.genre && t.genre && normalise(from.genre) === normalise(t.genre)) score += 0.05;
      if (energy === 'up') score += t.bpm >= from.bpm ? 0.05 : -0.05;
      if (energy === 'down') score += t.bpm <= from.bpm ? 0.05 : -0.05;
      void harmonicMove;
      out.push({ id: t.id, score: Math.round(score * 1000) / 1000 });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  it('ranks exactly like the brute-force scan', async () => {
    const l = await lib(SMALL);
    const tracks = l.allTracks().filter((t) => !t.isSample);
    for (const from of tracks.slice(0, 40)) {
      for (const [shift, energy] of [[6, undefined], [3, 'up'], [12, 'down']] as const) {
        const got = l.suggestNext(from.id, { limit: 100, maxTempoShiftPct: shift, energy }).map((s) => ({ id: s.track.id, score: s.score }));
        expect(got).toEqual(reference(l, from, shift, energy).slice(0, 100));
      }
    }
  });

  it('respects pools and exclusions', async () => {
    const l = await lib(SMALL);
    const from = l.allTracks()[0]!;
    const all = l.suggestNext(from.id, { limit: 20 });
    const pool = l.allTracks().filter((t) => all.slice(0, 5).some((s) => s.track.id === t.id));
    expect(l.suggestNext(from.id, { pool, limit: 20 }).map((s) => s.track.id)).toEqual(all.slice(0, 5).map((s) => s.track.id));
    const ex = l.suggestNext(from.id, { excludeIds: [all[0]!.track.id], limit: 5 });
    expect(ex.map((s) => s.track.id)).toEqual(all.slice(1, 6).map((s) => s.track.id));
  });
});

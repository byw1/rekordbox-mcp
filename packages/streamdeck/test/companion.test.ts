import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RekordboxLibrary, SharedStore, toSetTrack } from '@rekordbox-companion/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clock, Companion, isHarmonic, MIX_MODES, nextMixMode, pickMix, SetTimer, sessionStats } from '../src/companion.js';
import { renderStrip, renderWheel } from '../src/render.js';

const FIXTURE = join(import.meta.dirname, '..', '..', 'core', 'test', 'fixtures', 'small');
const quiet = { info() {}, warn() {}, error() {} };

describe('helpers', () => {
  it('formats clocks', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(65_000)).toBe('1:05');
    expect(clock(3_725_000)).toBe('1:02:05');
  });

  it('timer pauses and resets', () => {
    let now = 1000;
    const t = new SetTimer(() => now);
    t.toggle();
    now += 5000;
    t.toggle();
    now += 9000;
    expect(t.elapsedMs()).toBe(5000);
    t.toggle();
    now += 1000;
    expect(t.elapsedMs()).toBe(6000);
    t.reset();
    expect(t.running).toBe(false);
    expect(t.elapsedMs()).toBe(0);
  });

  it('cycles mix modes', () => {
    let m = MIX_MODES[0]!.id;
    const seen = new Set([m]);
    for (let i = 0; i < MIX_MODES.length; i++) seen.add((m = nextMixMode(m)));
    expect(seen.size).toBe(MIX_MODES.length);
    expect(m).toBe(MIX_MODES[0]!.id);
  });

  it('scores a session', () => {
    const t = (bpm: number, camelot: string) => ({ id: '', title: '', artist: '', album: '', genre: 'House', label: '', remixer: '', key: '', camelot, bpm, durationSec: 300, rating: 0, color: null, comment: '', year: null, dateAdded: null, playCount: 0, path: '', fileType: '', bitrate: 0, myTags: [], analysed: true });
    const s = sessionStats('Tonight', null, [t(120, '8A'), t(122, '9A'), t(124, '3B')], isHarmonic);
    expect(s).toMatchObject({ played: 3, minutes: 15, avgBpm: 122, firstBpm: 120, lastBpm: 124, topGenre: 'House', harmonicPct: 50 });
  });

  it('draws the key wheel and touch strip', () => {
    const w = decodeURIComponent(renderWheel('8A'));
    expect(w).toContain('>8A<');
    expect(w.match(/<path/g)?.length).toBe(24);
    const s = renderStrip({ label: 'Mix', title: 'A & B', camelot: '8A', bpm: '124', index: '1/3', progress: 0.5 });
    expect(s.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(Buffer.from(s.split(',')[1]!, 'base64').toString()).toContain('A &amp; B');
  });
});

describe('with a library', () => {
  let lib: RekordboxLibrary;
  beforeAll(async () => {
    lib = await RekordboxLibrary.open({ path: FIXTURE });
  });
  afterAll(() => lib.close());

  it('filters picks by intent', () => {
    const from = lib.track('1')!;
    const up = pickMix(lib, '1', 'up', { limit: 50 });
    expect(up.every((s) => s.track.bpm >= from.bpm - 0.05)).toBe(true);
    const down = pickMix(lib, '1', 'down', { limit: 50 });
    expect(down.every((s) => s.track.bpm <= from.bpm + 0.05)).toBe(true);
    const same = pickMix(lib, '1', 'same', { limit: 50 });
    expect(same.every((s) => s.keyMove === 'same' || s.keyMove === 'relative')).toBe(true);
    const pool = lib.playlistTracks('12').map((t) => t.id);
    expect(pickMix(lib, '1', 'best', { poolIds: pool, limit: 50 }).every((s) => pool.includes(s.track.id))).toBe(true);
  });

  it('follows the set when you play its next track, and reads the session', async () => {
    const store = new SharedStore(mkdtempSync(join(tmpdir(), 'rbc-store-')));
    // Last played in the fixture is track 4: put it third in the set.
    const ids = ['2', '3', '4', '5'];
    const set = await store.saveSet('Follow me', ids.map((id) => toSetTrack(lib.track(id)!)));
    await store.setActive(set.id, 0);
    const c = new Companion(quiet, store);
    await c.applySettings({ libraryPath: FIXTURE });
    expect(c.lastPlayed?.id).toBe('4');
    expect(c.active?.position).toBe(2);
    expect(c.next()?.track.id).toBe('5');
    expect(c.session?.played).toBeGreaterThan(0);
    expect(c.sets.map((s) => s.id)).toContain(set.id);
    expect((c.status().playlists as unknown[]).length).toBeGreaterThan(0);
    c.lib?.close();
  });

  it('does not follow when switched off', async () => {
    const store = new SharedStore(mkdtempSync(join(tmpdir(), 'rbc-store-')));
    const set = await store.saveSet('Stay', ['2', '4'].map((id) => toSetTrack(lib.track(id)!)));
    await store.setActive(set.id, 0);
    const c = new Companion(quiet, store);
    await c.applySettings({ libraryPath: FIXTURE, autoFollow: false });
    expect(c.active?.position).toBe(0);
    c.lib?.close();
  });
});

describe('update notice', () => {
  it('shows a newer release only while the check is on', async () => {
    const c = new Companion(quiet, new SharedStore(mkdtempSync(join(tmpdir(), 'rbc-upd-sd-'))));
    const info = { current: '0.2.0.0', latest: '0.3.0', available: true, url: 'https://example.test/r', checkedAt: '' };
    c.setUpdateChecker(async () => info);
    await c.checkUpdate();
    expect(c.status().update).toEqual({ latest: '0.3.0', current: '0.2.0.0', url: 'https://example.test/r' });
    await c.applySettings({ libraryPath: FIXTURE, updateCheck: false });
    expect(c.status().update).toBeNull();
    expect(c.status().updateCheck).toBe(false);
    c.setUpdateChecker(async () => ({ ...info, available: false }));
    await c.applySettings({ libraryPath: FIXTURE, updateCheck: true });
    await c.checkUpdate();
    expect(c.status().update).toBeNull();
    c.lib?.close();
  });
});

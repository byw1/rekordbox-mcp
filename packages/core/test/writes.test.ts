/**
 * Genre writes and bulk retagging, folder paths and sorting, and cue editing
 * with the analysis files kept in step (backed up, verified, undoable,
 * crash-safe).
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { anlzTags, LibraryEditor, readAnlzCues, RekordboxLibrary, SimulatedCrash, writeAnlzCues, type AnlzCue } from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');
const DAT = readFileSync(join(FIX, 'anlz', 'ANLZ0000.DAT'));
const EXT = readFileSync(join(FIX, 'anlz', 'ANLZ0000.EXT'));
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');

function setup(opts: { crashAt?: (s: string) => void } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rbc-writes-'));
  copyFileSync(join(FIX, 'small', 'master.db'), join(dir, 'master.db'));
  // Track 1's analysis files (AnalysisDataPath /PIONEER/USBANLZ/001/x/ANLZ0000.DAT)
  const anlzDir = join(dir, 'share', 'PIONEER', 'USBANLZ', '001', 'x');
  mkdirSync(anlzDir, { recursive: true });
  writeFileSync(join(anlzDir, 'ANLZ0000.DAT'), DAT);
  writeFileSync(join(anlzDir, 'ANLZ0000.EXT'), EXT);
  const loc = { dbPath: join(dir, 'master.db'), dataDir: dir, source: 'override' as const };
  const make = (crashAt?: (s: string) => void) => new LibraryEditor(loc, { dir: join(dir, 'companion'), isRunning: async () => false, crashAt });
  const editor = make(opts.crashAt);
  const open = () => RekordboxLibrary.openFile(join(dir, 'master.db'), dir);
  return { dir, editor, make, open, dat: join(anlzDir, 'ANLZ0000.DAT'), ext: join(anlzDir, 'ANLZ0000.EXT'), db: join(dir, 'master.db') };
}

const cue = (hotCue: number, timeMs: number, loopEndMs: number | null = null, comment = ''): AnlzCue => ({ hotCue, timeMs, loopEndMs, comment, colorCode: 0, rgb: [0, 0, 0] });

describe('ANLZ cue tags', () => {
  it('rewrites only the cue tags and reads them back', () => {
    const cues = [cue(1, 31000, null, 'Drop'), cue(4, 62000, 69800, 'Loop ✓'), cue(0, 0), cue(0, 120500)];
    const ext = writeAnlzCues(EXT, cues)!;
    expect(ext).not.toBeNull();
    expect(readAnlzCues(ext)!.map((c) => [c.hotCue, c.timeMs, c.loopEndMs, c.comment])).toEqual([
      [0, 0, null, ''],
      [0, 120500, null, ''],
      [1, 31000, null, 'Drop'],
      [4, 62000, 69800, 'Loop ✓'],
    ]);
    // Every non-cue tag is byte-identical and in the same order.
    const kept = (b: Buffer) => anlzTags(b).map((t) => (t.type === 'PCOB' || t.type === 'PCO2' ? t.type : b.subarray(t.start, t.start + t.lenTag).toString('base64')));
    expect(kept(ext)).toEqual(kept(EXT));
    expect(ext.readUInt32BE(8)).toBe(ext.length);
    // .DAT has only PCOB (no comments) and still round-trips.
    const dat = writeAnlzCues(DAT, cues)!;
    expect(readAnlzCues(dat)!.find((c) => c.hotCue === 4)).toMatchObject({ timeMs: 62000, loopEndMs: 69800, comment: '' });
    // Writing the same cues again changes nothing.
    expect(writeAnlzCues(ext, cues)!.equals(ext)).toBe(true);
    // Clearing gives back empty tags like the original.
    expect(writeAnlzCues(ext, [])!.equals(EXT)).toBe(true);
  });

  it('refuses files it does not fully understand', () => {
    expect(writeAnlzCues(Buffer.concat([EXT, Buffer.from([1, 2, 3])]), [])).toBeNull();
    expect(writeAnlzCues(Buffer.from('nope'), [])).toBeNull();
    const twoEx = readFileSync(join(FIX, 'usb', 'PIONEER', 'USBANLZ', 'P016', '0000875E', 'ANLZ0000.2EX'));
    expect(writeAnlzCues(twoEx, [])).toBeNull(); // no cue tags in .2EX
  });
});

describe('genre writes and retagging', () => {
  it('sets genres, creating new ones and reusing spelling variants', async () => {
    const { editor, open } = setup();
    const plan = await editor.preview([
      { op: 'setGenre', trackIds: ['1', '2'], genre: 'Minimal Techno' },
      { op: 'setGenre', trackIds: ['3'], genre: 'tech-house' },
      { op: 'setGenre', trackIds: ['4'], genre: null },
    ]);
    expect(plan.changes.map((c) => c.action)).toContain('new genre');
    await editor.apply(plan.id);
    const lib = await open();
    expect(lib.track('1')!.genre).toBe('Minimal Techno');
    expect(lib.track('2')!.genre).toBe('Minimal Techno');
    expect(lib.track('3')!.genre).toBe('Tech House'); // existing spelling reused
    expect(lib.track('4')!.genre).toBe('');
  });

  it('renames a genre across every track', async () => {
    const { editor, open } = setup();
    const before = (await open()).allTracks().filter((t) => t.genre === 'Garage').length;
    expect(before).toBeGreaterThan(0);
    const plan = await editor.preview([{ op: 'renameGenre', from: 'garage', to: 'UK Garage' }]);
    expect(plan.changes.find((c) => c.action === 'retag genre')).toMatchObject({ target: `${before} tracks`, before: 'Garage', after: 'UK Garage' });
    await editor.apply(plan.id);
    const lib = await open();
    expect(lib.allTracks().filter((t) => t.genre === 'UK Garage').length).toBe(before);
    expect(lib.allTracks().filter((t) => t.genre === 'Garage').length).toBe(0);
  });
});

describe('playlist folders', () => {
  it('creates nested folder paths, files playlists into them and sorts', async () => {
    const { editor, open } = setup();
    const plan = await editor.preview([
      { op: 'ensureFolder', path: 'Gigs/2026/December' },
      { op: 'createPlaylist', name: 'Friday', parent: 'Gigs/2026/December', trackIds: ['1', '2'] },
      { op: 'createPlaylist', name: 'Zebra', parent: 'Gigs' },
      { op: 'createPlaylist', name: 'Alpha', parent: 'Gigs' },
      { op: 'movePlaylist', playlist: 'Bangers', parent: 'Gigs/2026' },
      { op: 'sortFolder', folder: 'Gigs' },
    ]);
    // "Gigs" already exists: only 2026 and December are new.
    expect(plan.changes.filter((c) => c.action === 'new folder').map((c) => c.target)).toEqual(['2026', 'December']);
    await editor.apply(plan.id);
    const lib = await open();
    const gigs = lib.playlists().find((p) => p.name === 'Gigs')!;
    expect(gigs.children!.map((c) => c.name)).toEqual(['2026', 'Alpha', 'Friday Warmup', 'Zebra']);
    const y = gigs.children![0]!;
    expect(y.children!.map((c) => c.name)).toEqual(['December', 'Bangers']);
    expect(lib.playlistTracks(lib.findPlaylist('Friday')!.id).map((t) => t.id)).toEqual(['1', '2']);
    // Running it again creates nothing new.
    const again = await editor.preview([{ op: 'ensureFolder', path: 'gigs/2026/december' }]);
    expect(again.changes).toEqual([]);
  });

  it('refuses a path that does not exist when used as a parent', async () => {
    const { editor } = setup();
    await expect(editor.preview([{ op: 'createPlaylist', name: 'X', parent: 'Nope/Deeper' }])).rejects.toThrow(/No folder "Nope"/);
  });
});

describe('cue editing', () => {
  it('sets, moves and deletes cues in the library and the analysis files, and undo restores both', async () => {
    const { editor, open, dat, ext, db } = setup();
    const before = { dat: sha(dat), ext: sha(ext), db: sha(db) };
    const plan = await editor.preview([
      { op: 'setCue', trackId: '1', slot: 'A', timeMs: 32000, comment: 'Drop!' }, // moves existing A (31000)
      { op: 'setCue', trackId: '1', slot: 'C', timeMs: 90000, loopEndMs: 97800 },
      { op: 'setCue', trackId: '1', slot: 'memory', timeMs: 150000 },
      { op: 'deleteCue', trackId: '1', slot: 'D' },
    ]);
    expect(plan.changes.map((c) => c.action)).toEqual(['move cue', 'add cue', 'add cue', 'delete cue']);
    expect(plan.changes[0]).toMatchObject({ before: 'hot cue A at 0:31.0', after: 'hot cue A at 0:32.0 “Drop!”' });
    expect(sha(dat)).toBe(before.dat); // preview writes nothing

    const rec = await editor.apply(plan.id);
    const lib = await open();
    const cues = lib.cues('1').map((c) => [c.slot ?? 'mem', c.timeMs, c.loopEndMs, c.comment]);
    expect(cues).toEqual([
      ['mem', 0, null, ''],
      ['A', 32000, null, 'Drop!'],
      ['C', 90000, 97800, ''],
      ['mem', 150000, null, ''],
    ]);
    const extCues = readAnlzCues(readFileSync(ext))!.map((c) => [c.hotCue, c.timeMs, c.loopEndMs, c.comment]);
    expect(extCues).toEqual([
      [0, 0, null, ''],
      [0, 150000, null, ''],
      [1, 32000, null, 'Drop!'],
      [3, 90000, 97800, ''],
    ]);
    expect(readAnlzCues(readFileSync(dat))!.length).toBe(4);
    // The analysis files are in the backup.
    const manifest = JSON.parse(readFileSync(join(rec.backupDir, 'anlz.json'), 'utf8'));
    expect(manifest.map((m: { path: string }) => m.path).sort()).toEqual([dat, ext].sort());

    await editor.undo();
    expect(sha(dat)).toBe(before.dat);
    expect(sha(ext)).toBe(before.ext);
    expect((await open()).cues('1').map((c) => c.timeMs)).toEqual([0, 31000, 62000]);
  });

  it('keeps cues for tracks without analysis files in the library only, with a warning', async () => {
    const { editor, open } = setup();
    const plan = await editor.preview([{ op: 'setCue', trackId: '5', slot: 'B', timeMs: 1000 }]);
    expect(plan.warnings.join(' ')).toMatch(/analysis files were not found/);
    await editor.apply(plan.id);
    expect((await open()).cues('5')).toEqual([expect.objectContaining({ slot: 'B', timeMs: 1000 })]);
  });

  it('validates slots and times', async () => {
    const { editor } = setup();
    await expect(editor.preview([{ op: 'setCue', trackId: '1', slot: 'Z', timeMs: 1000 }])).rejects.toThrow(/A–H/);
    await expect(editor.preview([{ op: 'setCue', trackId: '1', slot: 'A', timeMs: 10_000_000 }])).rejects.toThrow(/outside/);
    await expect(editor.preview([{ op: 'setCue', trackId: '1', slot: 'A', timeMs: 5000, loopEndMs: 4000 }])).rejects.toThrow(/loop/i);
  });

  it('a stale analysis file blocks the apply', async () => {
    const { editor, ext } = setup();
    const plan = await editor.preview([{ op: 'setCue', trackId: '1', slot: 'E', timeMs: 5000 }]);
    // Rekordbox re-analysed the track in between.
    writeFileSync(ext, writeAnlzCues(EXT, [cue(2, 1234)])!);
    await expect(editor.apply(plan.id)).rejects.toThrow(/changed since this preview/);
  });

  it('a crash after the library was written but before the analysis files rolls everything back', async () => {
    const crashAt = (s: string) => {
      if (s === 'xml-written') throw new SimulatedCrash(s);
    };
    const { editor, make, dat, ext, db } = setup({ crashAt });
    const before = { dat: sha(dat), ext: sha(ext), db: sha(db) };
    const plan = await editor.preview([{ op: 'setCue', trackId: '1', slot: 'F', timeMs: 5000 }]);
    await expect(editor.apply(plan.id)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(sha(db)).not.toBe(before.db);
    const report = await make().recover();
    expect(report.outcome).toBe('rolled-back');
    expect(sha(db)).toBe(before.db);
    expect(sha(dat)).toBe(before.dat);
    expect(sha(ext)).toBe(before.ext);
  });

  it('a crash after everything was written completes the edit', async () => {
    const crashAt = (s: string) => {
      if (s === 'anlz-written') throw new SimulatedCrash(s);
    };
    const { editor, make, ext } = setup({ crashAt });
    const plan = await editor.preview([{ op: 'setCue', trackId: '1', slot: 'G', timeMs: 5000 }]);
    await expect(editor.apply(plan.id)).rejects.toBeInstanceOf(SimulatedCrash);
    const fresh = make();
    expect((await fresh.recover()).outcome).toBe('completed');
    expect((await fresh.history()).length).toBe(1);
    expect(readAnlzCues(readFileSync(ext))!.some((c) => c.hotCue === 7 && c.timeMs === 5000)).toBe(true);
  });
});

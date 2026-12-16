/**
 * Crash safety: kill a write at every step and check that the next start
 * leaves the library exactly as it was before, or exactly as intended after,
 * never in between.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkLibraryFiles, LibraryEditor, RekordboxLibrary, SimulatedCrash } from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<MASTER_PLAYLIST Version="1.0.0" AutomaticSync="0">
  <PLAYLISTS>
    <NODE Id="C" ParentId="0" Attribute="0" Timestamp="1704067200000" Lib_Type="0" CheckType="0"/>
  </PLAYLISTS>
</MASTER_PLAYLIST>
`;
const sha = (p: string): string | null => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex') : null);

function setup(fixture: 'small' | 'wal' = 'wal') {
  const dir = mkdtempSync(join(tmpdir(), 'rbc-journal-'));
  copyFileSync(join(FIX, fixture, 'master.db'), join(dir, 'master.db'));
  if (fixture === 'wal') copyFileSync(join(FIX, 'wal', 'master.db-wal'), join(dir, 'master.db-wal'));
  writeFileSync(join(dir, 'masterPlaylists6.xml'), XML);
  const loc = { dbPath: join(dir, 'master.db'), dataDir: dir, source: 'override' as const };
  const make = (crashAt?: (s: string) => void) => new LibraryEditor(loc, { dir: join(dir, 'companion'), isRunning: async () => false, crashAt });
  const files = () => ({ db: sha(join(dir, 'master.db')), wal: sha(join(dir, 'master.db-wal')), xml: sha(join(dir, 'masterPlaylists6.xml')) });
  return { dir, make, files, open: () => RekordboxLibrary.openFile(join(dir, 'master.db'), dir) };
}

const crashAtStep = (step: string) => (s: string) => {
  if (s === step) throw new SimulatedCrash(`crash at ${s}`);
};

const EDIT = [
  { op: 'setRating' as const, trackIds: ['1'], rating: 1 },
  { op: 'deletePlaylist' as const, playlist: 'Bangers' },
];

describe('write journal', () => {
  it('a clean write leaves no journal behind', async () => {
    const { make, dir } = setup();
    const ed = make();
    await ed.apply((await ed.preview(EDIT)).id);
    expect(existsSync(join(dir, 'companion', 'write-journal.json'))).toBe(false);
    expect((await ed.recover()).outcome).toBe('clean');
  });

  for (const step of ['journal-written', 'db-written', 'wal-removed', 'xml-written', 'history-saved']) {
    it(`an edit killed at "${step}" recovers to all-before or all-after`, async () => {
      const { make, files, open } = setup();
      const before = files();
      const crashy = make(crashAtStep(step));
      await expect(crashy.apply((await crashy.preview(EDIT)).id)).rejects.toBeInstanceOf(SimulatedCrash);

      // Next start of the app: a fresh editor finds the journal.
      const ed = make();
      expect(await ed.pendingJournal()).not.toBeNull();
      const r = await ed.recover();
      expect(await ed.pendingJournal()).toBeNull();
      const after = files();
      const lib = await open();
      const history = await ed.history();
      if (r.outcome === 'completed') {
        // Finished: new database, no stale WAL, edit recorded and undoable.
        expect(after.wal).toBeNull();
        expect(lib.track('1')!.rating).toBe(1);
        expect(lib.findPlaylist('Bangers')).toBeUndefined();
        expect(history).toHaveLength(1);
        await ed.undo();
        expect(files()).toEqual(before);
      } else {
        expect(['rolled-back', 'not-started']).toContain(r.outcome);
        expect(after).toEqual(before);
        expect(lib.findPlaylist('Bangers')).toBeDefined();
        expect(history).toHaveLength(0);
      }
      lib.close();
      // Steps where the new file is fully in place finish; earlier ones roll back.
      expect(r.outcome).toBe(step === 'xml-written' || step === 'history-saved' ? 'completed' : step === 'journal-written' ? 'not-started' : 'rolled-back');
    });
  }

  for (const step of ['restore-db-written', 'undo-restored']) {
    it(`an undo killed at "${step}" is finished on recovery`, async () => {
      const { make, files } = setup();
      const before = files();
      const first = make();
      await first.apply((await first.preview(EDIT)).id);
      const crashy = make(crashAtStep(step));
      await expect(crashy.undo()).rejects.toBeInstanceOf(SimulatedCrash);
      const ed = make();
      const r = await ed.recover();
      expect(r.outcome).toBe('completed');
      expect(files()).toEqual(before);
      expect((await ed.history())[0]!.undoneAt).toBeTruthy();
    });
  }

  it('apply recovers an interrupted write before starting a new one', async () => {
    const { make, open } = setup();
    const crashy = make(crashAtStep('db-written'));
    await expect(crashy.apply((await crashy.preview(EDIT)).id)).rejects.toBeInstanceOf(SimulatedCrash);
    const ed = make();
    await ed.apply((await ed.preview([{ op: 'setRating', trackIds: ['2'], rating: 2 }])).id);
    const lib = await open();
    expect(lib.findPlaylist('Bangers')).toBeDefined(); // first edit rolled back
    expect(lib.track('2')!.rating).toBe(2); // second applied
    lib.close();
  });

  it('leaves the library alone if Rekordbox changed it after the crash', async () => {
    const { make, dir } = setup();
    const crashy = make(crashAtStep('db-written'));
    await expect(crashy.apply((await crashy.preview(EDIT)).id)).rejects.toBeInstanceOf(SimulatedCrash);
    // Simulate Rekordbox saving something else on top.
    copyFileSync(join(FIX, 'small', 'master.db'), join(dir, 'master.db'));
    const ed = make();
    const r = await ed.recover();
    expect(r.outcome).toBe('needs-attention');
    expect(r.message).toMatch(/restore the backup/);
    expect(await ed.pendingJournal()).toBeNull(); // moved aside, kept for reference
    expect(sha(join(dir, 'master.db'))).toBe(sha(join(FIX, 'small', 'master.db')));
  });

  it('sweeps stale temporary files but not fresh ones', async () => {
    const { make, dir } = setup();
    const stale = join(dir, 'master.db.rbc-123-456.tmp');
    const fresh = join(dir, 'master.db.rbc-123-789.tmp');
    writeFileSync(stale, 'x');
    writeFileSync(fresh, 'x');
    const old = (Date.now() - 3600_000) / 1000;
    utimesSync(stale, old, old);
    const r = await make().recover();
    expect(r.removedTempFiles).toEqual([stale]);
    expect(existsSync(fresh)).toBe(true);
  });
});

describe('repair', () => {
  it('reports a healthy library', async () => {
    const { make } = setup();
    const ed = make();
    await ed.apply((await ed.preview(EDIT)).id);
    const r = await checkLibraryFiles(ed);
    expect(r.ok).toBe(true);
    expect(r.checks.find((c) => c.id === 'backups')!.status).toBe('ok');
    expect(r.backups).toHaveLength(1);
  });

  it('flags an interrupted write and a damaged file, and restores a backup', async () => {
    const { make, dir, files, open } = setup();
    const ed = make();
    await ed.apply((await ed.preview(EDIT)).id);
    const good = files();

    const crashy = make(crashAtStep('db-written'));
    await expect(crashy.apply((await crashy.preview([{ op: 'setRating', trackIds: ['3'], rating: 3 }])).id)).rejects.toBeInstanceOf(SimulatedCrash);
    let r = await checkLibraryFiles(make());
    expect(r.checks.find((c) => c.id === 'journal')).toMatchObject({ status: 'fail', fix: 'recover_interrupted_write' });
    // With no WAL to remove and no XML change, the new file being in place
    // means the edit had in fact finished: recovery completes it.
    expect((await make().recover()).outcome).toBe('completed');
    expect(files()).not.toEqual(good);
    expect((await make().history()).map((h) => h.summary)).toHaveLength(2);

    // Damage a data page: the integrity seal catches it.
    const db = readFileSync(join(dir, 'master.db'));
    db[4096 * 5 + 100]! ^= 0xff;
    writeFileSync(join(dir, 'master.db'), db);
    r = await checkLibraryFiles(make());
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.id === 'unlock')).toMatchObject({ status: 'fail', fix: 'restore_backup' });

    // Restore the backup taken before the first edit.
    const backups = await make().listBackups();
    const target = backups.filter((b) => b.label === 'before-edit').at(-1)!; // the oldest: before any edit
    const res = await make().restoreBackup(target.name);
    expect(existsSync(join(res.safetyBackup, 'master.db'))).toBe(true);
    const lib = await open();
    expect(lib.findPlaylist('Bangers')).toBeDefined();
    lib.close();
    expect((await checkLibraryFiles(make())).checks.find((c) => c.id === 'unlock')!.status).toBe('ok');
  });
});

import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { explainEditError, LibraryEditor, ReadOnlyError, readOnlyFromEnv, RekordboxLibrary, runUsbExport, SimulatedCrash } from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures', 'small', 'master.db');
const OPS = [{ op: 'setRating' as const, trackIds: ['1'], rating: 4 }];

let dir: string;
let db: string;
const editor = (opts = {}) => new LibraryEditor({ dbPath: db, dataDir: join(dir, 'lib'), source: 'override' }, { dir: join(dir, 'companion'), isRunning: async () => false, ...opts });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rbc-ro-'));
  mkdirSync(join(dir, 'lib'));
  db = join(dir, 'lib', 'master.db');
  copyFileSync(FIX, db);
});
afterEach(() => {
  delete process.env.RBC_READ_ONLY;
});

describe('read-only mode', () => {
  it('reads the switch, and an unfilled Claude placeholder counts as off', () => {
    for (const v of ['1', 'true', 'TRUE', ' yes ', 'on']) expect(readOnlyFromEnv({ RBC_READ_ONLY: v })).toBe(true);
    for (const v of [undefined, '', '0', 'false', '${user_config.read_only}']) expect(readOnlyFromEnv({ RBC_READ_ONLY: v })).toBe(false);
  });

  it('refuses preview, apply, undo and restore, and leaves every byte alone', async () => {
    const rw = editor({ readOnly: false });
    await rw.apply((await rw.preview(OPS)).id);
    const pending = await rw.preview([{ op: 'setRating', trackIds: ['1'], rating: 1 }]);
    const before = readFileSync(db);
    process.env.RBC_READ_ONLY = '1';
    const ro = editor();
    expect(ro.readOnly).toBe(true);
    await expect(ro.preview(OPS)).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(ro.apply(pending.id)).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(ro.undo()).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(ro.restoreBackup((await ro.listBackups())[0]!.name)).rejects.toBeInstanceOf(ReadOnlyError);
    expect(readFileSync(db).equals(before)).toBe(true);
    expect((await ro.status()).canWrite).toBe(false);
    expect((await ro.history()).length).toBe(1);
  });

  it('reports an interrupted write without touching it', async () => {
    const rw = editor({ readOnly: false, crashAt: (s: string) => { if (s === 'db-written') throw new SimulatedCrash(); } });
    await expect(rw.apply((await rw.preview(OPS)).id)).rejects.toBeInstanceOf(SimulatedCrash);
    const before = readFileSync(db);
    const ro = editor({ readOnly: true });
    expect((await ro.recover()).outcome).toBe('needs-attention');
    expect(readFileSync(db).equals(before)).toBe(true);
    expect(await ro.pendingJournal()).not.toBeNull();
    expect((await editor({ readOnly: false }).recover()).outcome).not.toBe('needs-attention');
  });

  it('refuses to write a USB stick', async () => {
    const lib = await RekordboxLibrary.openFile(db, join(dir, 'lib'));
    const root = join(dir, 'stick');
    mkdirSync(root);
    writeFileSync(join(root, 'keep.txt'), 'mine');
    await expect(runUsbExport(lib, { root, playlists: [{ name: 'x', trackIds: ['1'] }], readOnly: true })).rejects.toBeInstanceOf(ReadOnlyError);
    expect(readdirSync(root)).toEqual(['keep.txt']);
    lib.close();
  });

  it('explains itself in plain words', () => {
    expect(explainEditError(new ReadOnlyError())).toMatchObject({ code: 'read-only', fix: expect.stringContaining('Settings') });
  });
});

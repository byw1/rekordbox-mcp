/**
 * LibraryEditor: safe, undoable writes to a Rekordbox library.
 *
 * Every edit goes through the same steps:
 *  1. preview: decrypt a copy of master.db in memory, apply the changes there,
 *     and describe them. Nothing on disk changes.
 *  2. apply (only while Rekordbox is closed, and only if the library is still
 *     exactly what was previewed): re-apply on a fresh copy, integrity-check
 *     it, re-encrypt it, check the encrypted result decrypts and matches, take
 *     a verified backup of the current files, then atomically swap the new
 *     file in.
 *  3. undo: put the backed-up files back (after backing up the current state
 *     too), so any edit can be reverted.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, promises as fsp } from 'node:fs';
import { basename, join } from 'node:path';
import { applyPlaylistXml, EditError, EditRunner, type Change, type EditOp } from './edits.js';
import { companionDir, type LibraryLocation } from './locate.js';
import { isRekordboxRunning } from './process.js';
import { decryptDatabase, encryptDatabase } from './sqlcipher.js';
import { MemoryDatabase } from './sqlite.js';

export interface EditPlan {
  id: string;
  createdAt: string;
  ops: EditOp[];
  changes: Change[];
  summary: string;
  warnings: string[];
  /** Whether Rekordbox was open when this was previewed (it must be closed to apply). */
  rekordboxRunning: boolean;
}

export interface EditRecord {
  id: string;
  appliedAt: string;
  summary: string;
  changes: Change[];
  ops: EditOp[];
  /** Folder holding the library files as they were before this edit */
  backupDir: string;
  /** sha256 of master.db right after this edit */
  resultHash: string;
  undoneAt?: string;
  /** Backup of the state that the undo replaced (so an undo can itself be reverted by hand) */
  undoBackupDir?: string;
}

export class RekordboxRunningError extends EditError {
  constructor() {
    super('Rekordbox is open. Close Rekordbox (it locks and caches the library), then try again. Nothing was changed.');
    this.name = 'RekordboxRunningError';
  }
}

export class StalePlanError extends EditError {
  constructor() {
    super('The library changed since this preview (Rekordbox saved in between). Preview the changes again. Nothing was changed.');
    this.name = 'StalePlanError';
  }
}

export interface EditorOptions {
  /** Folder for backups and the edit history (default: the Rekordbox Companion folder). */
  dir?: string;
  /** Override the "is Rekordbox running?" check (tests). */
  isRunning?: () => Promise<boolean>;
  /** How many backups to keep (default 30). */
  keepBackups?: number;
}

interface DiskState {
  db: Buffer;
  wal: Buffer | null;
  shm: Buffer | null;
  xml: string | null;
  hash: string;
}

const sha = (b: Buffer | Uint8Array | string): string => createHash('sha256').update(b).digest('hex');

function summarise(changes: Change[]): string {
  if (!changes.length) return 'No changes (everything is already that way).';
  const counts = new Map<string, number>();
  for (const c of changes) counts.set(c.action, (counts.get(c.action) ?? 0) + 1);
  return [...counts.entries()].map(([a, n]) => (n > 1 ? `${a} ×${n}` : a)).join(', ');
}

async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  const tmp = `${path}.rbc-${process.pid}-${Date.now()}.tmp`;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, path);
}

async function readOpt(path: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(path);
  } catch {
    return null;
  }
}

export class LibraryEditor {
  readonly dir: string;
  private readonly plans = new Map<string, { plan: EditPlan; baseHash: string; at: number }>();
  private readonly isRunning: () => Promise<boolean>;
  private readonly keep: number;
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    readonly location: LibraryLocation,
    opts: EditorOptions = {},
  ) {
    this.dir = opts.dir ?? companionDir();
    this.isRunning = opts.isRunning ?? isRekordboxRunning;
    this.keep = opts.keepBackups ?? 30;
  }

  get backupsDir(): string {
    return join(this.dir, 'backups');
  }

  private get historyFile(): string {
    return join(this.dir, 'edit-history.json');
  }

  private get paths() {
    const db = this.location.dbPath;
    return { db, wal: `${db}-wal`, shm: `${db}-shm`, xml: join(this.location.dataDir, 'masterPlaylists6.xml') };
  }

  /** Serialises disk-changing operations. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private async readState(): Promise<DiskState> {
    const p = this.paths;
    const [db, wal, shm, xml] = await Promise.all([fsp.readFile(p.db), readOpt(p.wal), readOpt(p.shm), readOpt(p.xml)]);
    return { db, wal: wal?.length ? wal : null, shm, xml: xml ? xml.toString('utf8') : null, hash: sha(db) + ':' + (wal?.length ? sha(wal) : '-') };
  }

  /** Applies ops to an in-memory copy; returns the edited image and what changed. */
  private async build(state: DiskState, ops: EditOp[]) {
    const dec = decryptDatabase(state.db, state.wal);
    const db = await MemoryDatabase.fromBytes(dec.bytes, { writable: true });
    try {
      const runner = new EditRunner(db);
      runner.run(ops);
      const check = db.all<{ integrity_check: string }>('PRAGMA integrity_check');
      if (check.length !== 1 || check[0]!.integrity_check !== 'ok') throw new EditError('The edited library failed its integrity check, so nothing was written.');
      const counts = { tracks: Number(db.get<{ N: number }>('SELECT COUNT(*) AS N FROM djmdContent')?.N ?? 0) };
      return { dec, image: db.export(), runner, counts };
    } finally {
      db.close();
    }
  }

  /** Works out what the ops would change, without touching any file. */
  async preview(ops: EditOp[]): Promise<EditPlan> {
    const state = await this.readState();
    const { runner } = await this.build(state, ops);
    const plan: EditPlan = {
      id: randomUUID().slice(0, 8),
      createdAt: new Date().toISOString(),
      ops,
      changes: runner.changes,
      summary: summarise(runner.changes),
      warnings: runner.warnings,
      rekordboxRunning: await this.isRunning(),
    };
    const now = Date.now();
    for (const [k, v] of this.plans) if (now - v.at > 60 * 60_000) this.plans.delete(k);
    this.plans.set(plan.id, { plan, baseHash: state.hash, at: now });
    return plan;
  }

  getPlan(id: string): EditPlan | undefined {
    return this.plans.get(id)?.plan;
  }

  /** Writes a previewed plan to the library. */
  apply(planId: string): Promise<EditRecord> {
    return this.exclusive(async () => {
      const entry = this.plans.get(planId);
      if (!entry) throw new EditError(`No pending preview "${planId}". Preview the changes again.`);
      if (!entry.plan.changes.length) throw new EditError('That preview has no changes to apply.');
      if (await this.isRunning()) throw new RekordboxRunningError();
      const state = await this.readState();
      if (state.hash !== entry.baseHash) throw new StalePlanError();

      const { dec, image, runner, counts } = await this.build(state, entry.plan.ops);
      const encrypted = encryptDatabase(image, dec.salt, { fileFormat: dec.fileFormat });

      // The encrypted file must decrypt back to exactly the edited image.
      const round = decryptDatabase(encrypted);
      const roundBytes = Buffer.from(round.bytes);
      roundBytes[18] = image[18]!;
      roundBytes[19] = image[19]!;
      if (!roundBytes.equals(Buffer.from(image))) throw new EditError('Verification of the re-encrypted library failed, so nothing was written.');
      const check = await MemoryDatabase.fromBytes(round.bytes);
      try {
        const n = Number(check.get<{ N: number }>('SELECT COUNT(*) AS N FROM djmdContent')?.N ?? -1);
        if (n !== counts.tracks) throw new EditError('Verification of the re-encrypted library failed, so nothing was written.');
      } finally {
        check.close();
      }

      const id = entry.plan.id;
      const backupDir = await this.backup(state, id, 'before-edit');
      const p = this.paths;
      const newXml = state.xml !== null && runner.xml.length ? applyPlaylistXml(state.xml, runner.xml) : null;
      try {
        if (await this.isRunning()) throw new RekordboxRunningError();
        await writeAtomic(p.db, encrypted);
        // The WAL's committed pages are already merged into the new file; a stale WAL
        // would be replayed on top of it, so it must go.
        await fsp.rm(p.wal, { force: true });
        await fsp.rm(p.shm, { force: true });
        if (newXml !== null && newXml !== state.xml) await writeAtomic(p.xml, newXml);
      } catch (e) {
        await this.restoreFrom(backupDir).catch(() => undefined);
        throw e;
      }
      const written = await fsp.readFile(p.db);
      if (!written.equals(encrypted)) {
        await this.restoreFrom(backupDir).catch(() => undefined);
        throw new EditError('The library file did not read back as written; the previous version was restored.');
      }

      const record: EditRecord = {
        id,
        appliedAt: new Date().toISOString(),
        summary: entry.plan.summary,
        changes: runner.changes,
        ops: entry.plan.ops,
        backupDir,
        resultHash: sha(written),
      };
      const history = await this.history();
      history.push(record);
      await this.saveHistory(history);
      this.plans.delete(planId);
      await this.prune(history);
      return record;
    });
  }

  /** Copies the current library files into a new, verified backup folder. */
  private async backup(state: DiskState, id: string, label: string): Promise<string> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dir = join(this.backupsDir, `${stamp}-${label}-${id}`);
    await fsp.mkdir(dir, { recursive: true });
    const files: Array<[string, Buffer | string | null]> = [
      ['master.db', state.db],
      ['master.db-wal', state.wal],
      ['masterPlaylists6.xml', state.xml],
    ];
    for (const [name, data] of files) {
      if (data === null) continue;
      await writeAtomic(join(dir, name), data);
      const back = await fsp.readFile(join(dir, name));
      if (sha(back) !== sha(data)) throw new EditError('Could not make a verified backup, so nothing was changed.');
    }
    // Make sure the backup is a readable library before relying on it.
    decryptDatabase(state.db, state.wal);
    await writeAtomic(join(dir, 'backup.json'), JSON.stringify({ createdAt: new Date().toISOString(), source: this.location.dbPath, label, editId: id }, null, 2));
    return dir;
  }

  private async restoreFrom(dir: string): Promise<void> {
    const p = this.paths;
    const db = await fsp.readFile(join(dir, 'master.db'));
    const wal = await readOpt(join(dir, 'master.db-wal'));
    const xml = await readOpt(join(dir, 'masterPlaylists6.xml'));
    decryptDatabase(db, wal); // refuse to restore something unreadable
    await fsp.rm(p.shm, { force: true });
    await writeAtomic(p.db, db);
    if (wal) await writeAtomic(p.wal, wal);
    else await fsp.rm(p.wal, { force: true });
    if (xml) await writeAtomic(p.xml, xml);
  }

  async history(): Promise<EditRecord[]> {
    try {
      const data = JSON.parse(await fsp.readFile(this.historyFile, 'utf8')) as { edits?: EditRecord[] };
      return (data.edits ?? []).filter((e) => e && e.id);
    } catch {
      return [];
    }
  }

  private async saveHistory(edits: EditRecord[]): Promise<void> {
    await fsp.mkdir(this.dir, { recursive: true });
    await writeAtomic(this.historyFile, JSON.stringify({ version: 1, library: this.location.dbPath, edits: edits.slice(-200) }, null, 2));
  }

  private async prune(history: EditRecord[]): Promise<void> {
    let entries: string[];
    try {
      entries = (await fsp.readdir(this.backupsDir)).sort();
    } catch {
      return;
    }
    const inUse = new Set(history.filter((h) => !h.undoneAt).slice(-this.keep).map((h) => basename(h.backupDir)));
    const excess = entries.length - this.keep;
    for (const name of entries.slice(0, Math.max(0, excess))) {
      if (!inUse.has(name)) await fsp.rm(join(this.backupsDir, name), { recursive: true, force: true });
    }
  }

  /**
   * Reverts the library to how it was before edit `id` (default: the latest
   * edit not yet undone). This also reverts any later edits. Refuses if the
   * library changed since the latest edit, unless `force`.
   */
  undo(opts: { id?: string; force?: boolean } = {}): Promise<{ undone: EditRecord[]; safetyBackup: string }> {
    return this.exclusive(async () => {
      const history = await this.history();
      const live = history.filter((h) => !h.undoneAt);
      if (!live.length) throw new EditError('There are no edits to undo.');
      const target = opts.id ? live.find((h) => h.id === opts.id) : live[live.length - 1];
      if (!target) throw new EditError(`No edit "${opts.id}" that can be undone.`);
      if (!existsSync(join(target.backupDir, 'master.db'))) throw new EditError('The backup for that edit is gone, so it cannot be undone.');
      if (await this.isRunning()) throw new RekordboxRunningError();
      const state = await this.readState();
      const latest = live[live.length - 1]!;
      if (sha(state.db) !== latest.resultHash && !opts.force) {
        throw new EditError(
          'The library has changed in Rekordbox since the last edit. Undoing now would also throw away those newer changes. ' +
            'If that is fine, undo again with force. Nothing was changed.',
        );
      }
      const safetyBackup = await this.backup(state, target.id, 'before-undo');
      await this.restoreFrom(target.backupDir);
      const now = new Date().toISOString();
      const undone = live.slice(live.indexOf(target));
      for (const h of undone) {
        h.undoneAt = now;
        h.undoBackupDir = safetyBackup;
      }
      await this.saveHistory(history);
      return { undone, safetyBackup };
    });
  }

  async status(): Promise<{ rekordboxRunning: boolean; canWrite: boolean; backupsDir: string; edits: number; lastEdit: EditRecord | null }> {
    const running = await this.isRunning();
    const history = await this.history();
    const live = history.filter((h) => !h.undoneAt);
    return { rekordboxRunning: running, canWrite: !running, backupsDir: this.backupsDir, edits: live.length, lastEdit: live[live.length - 1] ?? null };
  }
}

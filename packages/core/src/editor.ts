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
 *
 * Crash safety: before the first library file is touched, a write journal
 * (write-journal.json in the companion folder) records the backup and the
 * hashes of the files before and after. If the computer dies, the app is
 * killed or the disk fills up mid-write, the next start finds the journal and
 * `recover()` either confirms the write finished or puts the backup back, so
 * the library is never left half-written (e.g. a new master.db next to a stale
 * WAL that Rekordbox would replay on top of it).
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, promises as fsp } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { kindToHotCue, writeAnlzCues, writeAnlzPath, type AnlzCue } from './anlzcues.js';
import { problemText } from './problems.js';
import { applyPlaylistXml, EditError, EditRunner, type Change, type EditOp } from './edits.js';
import { companionDir, type LibraryLocation } from './locate.js';
import { isRekordboxRunning } from './process.js';
import { ReadOnlyError, readOnlyFromEnv } from './readonly.js';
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

/** What a write in progress was doing, saved before touching any library file. */
export interface WriteJournal {
  version: 1;
  kind: 'edit' | 'undo' | 'restore';
  id: string;
  startedAt: string;
  library: string;
  /** Verified backup of the library as it was before this write */
  backupDir: string;
  before: { db: string; wal: string | null; xml: string | null };
  after: { db: string; xml: string | null };
  /** For edits: the history record to save once the write is confirmed */
  record?: EditRecord;
  /** Analysis files this write changes, with the sha256 each must have afterwards */
  anlzAfter?: Record<string, string>;
  /** For undo: the history ids being undone */
  undoIds?: string[];
  undoBackupDir?: string;
}

export type RecoveryOutcome =
  /** No interrupted write was found */
  | 'clean'
  /** The interrupted write had finished; its bookkeeping was completed */
  | 'completed'
  /** The write had not started on disk; nothing needed doing */
  | 'not-started'
  /** The write was cut off part way; the backup was put back */
  | 'rolled-back'
  /** The library changed since (Rekordbox saved), so it was left alone */
  | 'needs-attention';

export interface RecoveryReport {
  outcome: RecoveryOutcome;
  journal: WriteJournal | null;
  message: string;
  removedTempFiles: string[];
}

export interface BackupInfo {
  name: string;
  dir: string;
  createdAt: string | null;
  label: string | null;
  editId: string | null;
  bytes: number;
}

/** Thrown by the test-only crash hook; skips every cleanup, like a real crash. */
export class SimulatedCrash extends Error {}

export interface EditorOptions {
  /** Folder for backups and the edit history (default: the Rekordbox Companion folder). */
  dir?: string;
  /** Override the "is Rekordbox running?" check (tests). */
  isRunning?: () => Promise<boolean>;
  /** How many backups to keep (default 30). */
  keepBackups?: number;
  /** Refuse every write (default: the RBC_READ_ONLY environment switch). */
  readOnly?: boolean;
  /** Tests only: called at each step of a write; throw SimulatedCrash to simulate a crash there. */
  crashAt?: (step: string) => void;
}

interface DiskState {
  db: Buffer;
  wal: Buffer | null;
  shm: Buffer | null;
  xml: string | null;
  hash: string;
}

const sha = (b: Buffer | Uint8Array | string): string => createHash('sha256').update(b).digest('hex');

/** An analysis (ANLZ) file rewritten to carry a track's new cues. */
interface AnlzUpdate {
  path: string;
  before: Buffer;
  after: Buffer;
}

const anlzHash = (list: AnlzUpdate[]): string => list.map((u) => `${u.path}=${sha(u.before)}`).sort().join(';');

function summarise(changes: Change[]): string {
  if (!changes.length) return 'No changes (everything is already that way).';
  const counts = new Map<string, number>();
  for (const c of changes) counts.set(c.action, (counts.get(c.action) ?? 0) + 1);
  return [...counts.entries()].map(([a, n]) => (n > 1 ? `${a} ×${n}` : a)).join(', ');
}

const TMP_RE = /\.rbc-\d+-\d+\.tmp$/;

/** Flushes a directory entry (rename) to disk where the OS allows it. */
async function syncDir(dir: string): Promise<void> {
  if (process.platform === 'win32') return; // directories can't be opened for fsync on Windows
  try {
    const fh = await fsp.open(dir, 'r');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
  } catch {
    // best effort
  }
}

async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  const tmp = `${path}.rbc-${process.pid}-${Date.now()}.tmp`;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } catch (e) {
    await fh.close().catch(() => undefined);
    await fsp.rm(tmp, { force: true });
    throw e;
  }
  await fh.close();
  await fsp.rename(tmp, path);
  await syncDir(dirname(path));
}

const shaOpt = (b: Buffer | string | null): string | null => (b === null ? null : sha(b));

async function readOpt(path: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(path);
  } catch {
    return null;
  }
}

export class LibraryEditor {
  readonly dir: string;
  private readonly plans = new Map<string, { plan: EditPlan; baseHash: string; anlzHash: string; at: number }>();
  private readonly isRunning: () => Promise<boolean>;
  private readonly keep: number;
  readonly readOnly: boolean;
  private readonly crashAt: (step: string) => void;
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    readonly location: LibraryLocation,
    opts: EditorOptions = {},
  ) {
    if (location.device) {
      const problem = {
        code: 'usb-read-only',
        title: 'You are looking at a USB stick made for CDJs, and those are read-only here.',
        fix: 'Make the change in the library on your computer, then export to the stick again. To switch libraries, ask "switch library".',
      };
      throw Object.assign(new EditError(problemText(problem)), { problem });
    }
    this.dir = opts.dir ?? companionDir();
    this.isRunning = opts.isRunning ?? isRekordboxRunning;
    this.keep = opts.keepBackups ?? 30;
    this.readOnly = opts.readOnly ?? readOnlyFromEnv();
    this.crashAt = opts.crashAt ?? (() => {});
  }

  get journalFile(): string {
    return join(this.dir, 'write-journal.json');
  }

  /** The write journal of an interrupted write, if there is one. */
  async pendingJournal(): Promise<WriteJournal | null> {
    try {
      const j = JSON.parse(await fsp.readFile(this.journalFile, 'utf8')) as WriteJournal;
      return j && j.version === 1 && j.backupDir ? j : null;
    } catch {
      return null;
    }
  }

  private async writeJournal(j: WriteJournal): Promise<void> {
    await fsp.mkdir(this.dir, { recursive: true });
    await writeAtomic(this.journalFile, JSON.stringify(j, null, 2));
  }

  private async clearJournal(): Promise<void> {
    await fsp.rm(this.journalFile, { force: true });
    await syncDir(this.dir);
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

  private assertWritable(): void {
    if (this.readOnly) throw new ReadOnlyError();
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
      const anlz = await this.anlzUpdates(db, runner);
      return { dec, image: db.export(), runner, counts, anlz };
    } finally {
      db.close();
    }
  }

  /** Absolute path of an analysis file from djmdContent.AnalysisDataPath, or null if it points outside the analysis folder. */
  private anlzPath(rel: string): string | null {
    const share = resolve(this.location.dataDir, 'share');
    const p = resolve(share, rel.replace(/^[\\/]+/, ''));
    return p.startsWith(share + sep) ? p : null;
  }

  /** New contents of the .DAT/.EXT files of every track whose cues or audio path changed. */
  private async anlzUpdates(db: MemoryDatabase, runner: EditRunner): Promise<AnlzUpdate[]> {
    const out: AnlzUpdate[] = [];
    // Files that moved: the analysis files name the audio path too.
    for (const [id, { from, to }] of runner.movedTracks) {
      const row = db.get<{ P: unknown }>('SELECT AnalysisDataPath AS P FROM djmdContent WHERE ID=?', [id]);
      const dat = row?.P ? this.anlzPath(String(row.P)) : null;
      if (!dat) continue;
      for (const path of [dat, dat.replace(/\.DAT$/i, '.EXT'), dat.replace(/\.DAT$/i, '.2EX')]) {
        const before = out.some((u) => u.path === path) ? null : await readOpt(path);
        const after = before && writeAnlzPath(before, from, to);
        if (before && after) out.push({ path, before, after });
      }
    }
    for (const id of runner.cueTracks) {
      const row = db.get<{ P: unknown; T: unknown }>('SELECT AnalysisDataPath AS P, Title AS T FROM djmdContent WHERE ID=?', [id]);
      const dat = row?.P ? this.anlzPath(String(row.P)) : null;
      const name = String(row?.T ?? id);
      if (!dat) {
        runner.warnings.push(`"${name}" has no analysis files, so its cues are saved in the library only (Rekordbox writes them out when it next analyses or exports the track).`);
        continue;
      }
      const cues: AnlzCue[] = db
        .all<{ InMsec: unknown; OutMsec: unknown; Kind: unknown; Comment: unknown }>(
          `SELECT InMsec, OutMsec, Kind, Comment FROM djmdCue c WHERE ContentID=? AND ${db.columns('djmdCue').includes('rb_local_deleted') ? 'COALESCE(c.rb_local_deleted,0)=0' : '1=1'}`,
          [id],
        )
        .map((r) => {
          const out_ = Number(r.OutMsec ?? -1);
          const inMs = Number(r.InMsec ?? 0);
          return { hotCue: kindToHotCue(Number(r.Kind ?? 0)), timeMs: inMs, loopEndMs: out_ > inMs ? out_ : null, comment: String(r.Comment ?? ''), colorCode: 0, rgb: [0, 0, 0] as [number, number, number] };
        });
      let touched = 0;
      for (const path of [dat, dat.replace(/\.DAT$/i, '.EXT')]) {
        // A track can move and get new cues in one change: build on the first rewrite.
        const earlier = out.find((u) => u.path === path);
        const before = earlier?.after ?? (await readOpt(path));
        if (!before) continue;
        const after = writeAnlzCues(before, cues);
        if (!after) {
          runner.warnings.push(`The analysis file ${basename(path)} of "${name}" has a layout this version can't safely update, so it was left alone; the cues are saved in the library.`);
          continue;
        }
        touched++;
        if (earlier) earlier.after = after;
        else if (!after.equals(before)) out.push({ path, before, after });
      }
      if (!touched) runner.warnings.push(`"${name}"'s analysis files were not found, so its cues are saved in the library only.`);
    }
    return out;
  }

  /** Works out what the ops would change, without touching any file. */
  async preview(ops: EditOp[]): Promise<EditPlan> {
    this.assertWritable(); // a preview that can never be applied would only mislead
    // Never preview on top of a half-finished write.
    if (await this.pendingJournal()) await this.recover();
    const state = await this.readState();
    const { runner, anlz } = await this.build(state, ops);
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
    this.plans.set(plan.id, { plan, baseHash: state.hash, anlzHash: anlzHash(anlz), at: now });
    return plan;
  }

  getPlan(id: string): EditPlan | undefined {
    return this.plans.get(id)?.plan;
  }

  /** Writes a previewed plan to the library. */
  apply(planId: string): Promise<EditRecord> {
    return this.exclusive(async () => {
      this.assertWritable();
      await this.recoverLocked();
      const entry = this.plans.get(planId);
      if (!entry) throw new EditError(`No pending preview "${planId}". Preview the changes again.`);
      if (!entry.plan.changes.length) throw new EditError('That preview has no changes to apply.');
      if (await this.isRunning()) throw new RekordboxRunningError();
      const state = await this.readState();
      if (state.hash !== entry.baseHash) throw new StalePlanError();

      const { dec, image, runner, counts, anlz } = await this.build(state, entry.plan.ops);
      if (anlzHash(anlz) !== entry.anlzHash) throw new StalePlanError();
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
      const backupDir = await this.backup(state, id, 'before-edit', {}, anlz.map((u) => ({ path: u.path, data: u.before })));
      const p = this.paths;
      const newXml = state.xml !== null && runner.xml.length ? applyPlaylistXml(state.xml, runner.xml) : null;
      const xmlAfter = newXml !== null && newXml !== state.xml ? newXml : state.xml;
      const record: EditRecord = {
        id,
        appliedAt: new Date().toISOString(),
        summary: entry.plan.summary,
        changes: runner.changes,
        ops: entry.plan.ops,
        backupDir,
        resultHash: sha(encrypted),
      };
      await this.writeJournal({
        version: 1,
        kind: 'edit',
        id,
        startedAt: record.appliedAt,
        library: p.db,
        backupDir,
        before: { db: sha(state.db), wal: shaOpt(state.wal), xml: shaOpt(state.xml) },
        after: { db: record.resultHash, xml: shaOpt(xmlAfter) },
        ...(anlz.length ? { anlzAfter: Object.fromEntries(anlz.map((u) => [u.path, sha(u.after)])) } : {}),
        record,
      });
      try {
        this.crashAt('journal-written');
        if (await this.isRunning()) throw new RekordboxRunningError();
        await writeAtomic(p.db, encrypted);
        this.crashAt('db-written');
        // The WAL's committed pages are already merged into the new file; a stale WAL
        // would be replayed on top of it, so it must go.
        await fsp.rm(p.wal, { force: true });
        await fsp.rm(p.shm, { force: true });
        this.crashAt('wal-removed');
        if (newXml !== null && newXml !== state.xml) await writeAtomic(p.xml, newXml);
        this.crashAt('xml-written');
        for (const u of anlz) {
          await writeAtomic(u.path, u.after);
          if (!(await fsp.readFile(u.path)).equals(u.after)) throw new EditError('An analysis file did not read back as written; the previous version was restored.');
        }
        if (anlz.length) this.crashAt('anlz-written');
        const written = await fsp.readFile(p.db);
        if (!written.equals(encrypted)) throw new EditError('The library file did not read back as written; the previous version was restored.');
      } catch (e) {
        if (e instanceof SimulatedCrash) throw e;
        await this.restoreFrom(backupDir).then(() => this.clearJournal(), () => undefined);
        throw e;
      }

      const history = await this.history();
      history.push(record);
      await this.saveHistory(history);
      this.crashAt('history-saved');
      await this.clearJournal();
      this.plans.delete(planId);
      await this.prune(history);
      return record;
    });
  }

  /** Copies the current library files into a new, verified backup folder. */
  private async backup(state: DiskState, id: string, label: string, opts: { requireReadable?: boolean } = {}, anlz: Array<{ path: string; data: Buffer }> = []): Promise<string> {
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
    // Analysis files the write will change, with a manifest of where they belong.
    if (anlz.length) {
      await fsp.mkdir(join(dir, 'anlz'), { recursive: true });
      const manifest: Array<{ file: string; path: string; sha: string }> = [];
      for (const [i, a] of anlz.entries()) {
        const file = `${i}-${basename(a.path)}`;
        await writeAtomic(join(dir, 'anlz', file), a.data);
        if (sha(await fsp.readFile(join(dir, 'anlz', file))) !== sha(a.data)) throw new EditError('Could not make a verified backup, so nothing was changed.');
        manifest.push({ file, path: a.path, sha: sha(a.data) });
      }
      await writeAtomic(join(dir, 'anlz.json'), JSON.stringify(manifest, null, 2));
    }
    // Make sure the backup is a readable library before relying on it. (A copy
    // of a damaged library taken before restoring over it is kept regardless.)
    if (opts.requireReadable !== false) decryptDatabase(state.db, state.wal);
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
    this.crashAt('restore-db-written');
    if (wal) await writeAtomic(p.wal, wal);
    else await fsp.rm(p.wal, { force: true });
    if (xml) await writeAtomic(p.xml, xml);
    await this.restoreAnlz(dir);
  }

  /** The analysis files a backup holds (and where they go). */
  private async anlzManifest(dir: string): Promise<Array<{ file: string; path: string; sha: string }>> {
    try {
      const m = JSON.parse(await fsp.readFile(join(dir, 'anlz.json'), 'utf8')) as Array<{ file: string; path: string; sha: string }>;
      // Only ever write inside this library's analysis folder.
      const share = resolve(this.location.dataDir, 'share') + sep;
      return Array.isArray(m) ? m.filter((x) => x && typeof x.path === 'string' && resolve(x.path).startsWith(share) && !/[\\/]/.test(x.file)) : [];
    } catch {
      return [];
    }
  }

  private async restoreAnlz(dir: string): Promise<void> {
    for (const m of await this.anlzManifest(dir)) {
      const data = await fsp.readFile(join(dir, 'anlz', m.file));
      if (sha(data) !== m.sha) throw new EditError(`The backed-up analysis file ${m.file} is damaged, so it was not restored.`);
      await writeAtomic(m.path, data);
    }
  }

  /** Current contents of the analysis files that restoring these backups would overwrite. */
  private async currentAnlz(dirs: string[]): Promise<Array<{ path: string; data: Buffer }>> {
    const paths = new Set<string>();
    for (const d of dirs) for (const m of await this.anlzManifest(d)) paths.add(m.path);
    const out: Array<{ path: string; data: Buffer }> = [];
    for (const path of paths) {
      const data = await readOpt(path);
      if (data) out.push({ path, data });
    }
    return out;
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
      this.assertWritable();
      await this.recoverLocked();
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
      const undone = live.slice(live.indexOf(target));
      const safetyBackup = await this.backup(state, target.id, 'before-undo', {}, await this.currentAnlz(undone.map((h) => h.backupDir)));
      const target_ = await this.backupHashes(target.backupDir);
      await this.writeJournal({
        version: 1,
        kind: 'undo',
        id: target.id,
        startedAt: new Date().toISOString(),
        library: this.paths.db,
        backupDir: safetyBackup,
        before: { db: sha(state.db), wal: shaOpt(state.wal), xml: shaOpt(state.xml) },
        after: { db: target_.db, xml: target_.xml ?? shaOpt(state.xml) },
        undoIds: undone.map((h) => h.id),
        undoBackupDir: target.backupDir,
      });
      try {
        // Later edits' analysis files first (newest to oldest), then the target's backup.
        for (const h of [...undone].reverse()) if (h !== target) await this.restoreAnlz(h.backupDir);
        await this.restoreFrom(target.backupDir);
      } catch (e) {
        if (e instanceof SimulatedCrash) throw e;
        await this.restoreFrom(safetyBackup).then(() => this.clearJournal(), () => undefined);
        throw e;
      }
      this.crashAt('undo-restored');
      const now = new Date().toISOString();
      for (const h of undone) {
        h.undoneAt = now;
        h.undoBackupDir = safetyBackup;
      }
      await this.saveHistory(history);
      await this.clearJournal();
      return { undone, safetyBackup };
    });
  }

  private async backupHashes(dir: string): Promise<{ db: string; xml: string | null }> {
    const [db, xml] = await Promise.all([fsp.readFile(join(dir, 'master.db')), readOpt(join(dir, 'masterPlaylists6.xml'))]);
    return { db: sha(db), xml: shaOpt(xml) };
  }

  /**
   * Finishes or reverts a write that was interrupted (crash, power cut, killed
   * app, full disk), and removes temporary files it left behind. Safe to call
   * any time; does nothing when there is nothing to recover.
   */
  recover(): Promise<RecoveryReport> {
    return this.exclusive(() => this.recoverLocked());
  }

  private async recoverLocked(): Promise<RecoveryReport> {
    if (this.readOnly) {
      // Look, but leave everything where it is.
      const pending = await this.pendingJournal();
      return pending
        ? { outcome: 'needs-attention', journal: pending, message: `A ${pending.kind} started ${pending.startedAt} was interrupted. Read-only mode is on, so nothing was touched; turn it off to finish or undo that change.`, removedTempFiles: [] }
        : { outcome: 'clean', journal: null, message: 'No interrupted writes.', removedTempFiles: [] };
    }
    const removedTempFiles = await this.removeTempFiles();
    const j = await this.pendingJournal();
    if (!j) return { outcome: 'clean', journal: null, message: 'No interrupted writes.', removedTempFiles };
    if (j.library !== this.location.dbPath) {
      return { outcome: 'needs-attention', journal: j, message: `An interrupted write for another library (${j.library}) is pending; open that library to recover it.`, removedTempFiles };
    }
    const p = this.paths;
    const [db, wal, xml] = await Promise.all([readOpt(p.db), readOpt(p.wal), readOpt(p.xml)]);
    const dbHash = shaOpt(db);
    const walHash = wal?.length ? sha(wal) : null;
    const xmlHash = shaOpt(xml);

    const finishBookkeeping = async (): Promise<void> => {
      const history = await this.history();
      if (j.kind === 'edit' && j.record && !history.some((h) => h.id === j.record!.id)) history.push(j.record);
      if (j.kind === 'undo' && j.undoIds) {
        const now = new Date().toISOString();
        for (const h of history) if (j.undoIds.includes(h.id) && !h.undoneAt) Object.assign(h, { undoneAt: now, undoBackupDir: j.backupDir });
      }
      await this.saveHistory(history);
      await this.clearJournal();
    };

    const blocked = async (): Promise<RecoveryReport | null> =>
      (await this.isRunning())
        ? { outcome: 'needs-attention', journal: j, message: `A ${j.kind} started ${j.startedAt} was interrupted. Close Rekordbox so it can be finished or undone safely.`, removedTempFiles }
        : null;

    let anlzDone = true;
    for (const [path, want] of Object.entries(j.anlzAfter ?? {})) if (shaOpt(await readOpt(path)) !== want) anlzDone = false;
    const done = dbHash === j.after.db && (j.kind !== 'edit' || walHash === null) && (j.after.xml === null || xmlHash === j.after.xml) && anlzDone;
    if (done) {
      await finishBookkeeping();
      return { outcome: 'completed', journal: j, message: `The ${j.kind} started ${j.startedAt} had finished writing; its record was saved.`, removedTempFiles };
    }
    const untouched = dbHash === j.before.db && walHash === j.before.wal && xmlHash === j.before.xml;
    if (untouched) {
      await this.clearJournal();
      return { outcome: 'not-started', journal: j, message: `The ${j.kind} started ${j.startedAt} never reached the library files; nothing was changed.`, removedTempFiles };
    }
    const partOfThisWrite = (dbHash === j.before.db || dbHash === j.after.db) && (xmlHash === j.before.xml || xmlHash === j.after.xml || xmlHash === null);
    if (partOfThisWrite && existsSync(join(j.backupDir, 'master.db'))) {
      const wait = await blocked();
      if (wait) return wait;
      if (j.kind === 'undo' && j.undoBackupDir && existsSync(join(j.undoBackupDir, 'master.db'))) {
        // Finish the undo (restoring the same backup again is idempotent).
        await this.restoreFrom(j.undoBackupDir);
        await finishBookkeeping();
        return { outcome: 'completed', journal: j, message: `The undo started ${j.startedAt} was cut off part way; it has now been finished.`, removedTempFiles };
      }
      await this.restoreFrom(j.backupDir);
      await this.clearJournal();
      return { outcome: 'rolled-back', journal: j, message: `The ${j.kind} started ${j.startedAt} was cut off part way, so the library was put back exactly as it was before it.`, removedTempFiles };
    }
    // Keep the journal for reference, but out of the way of future writes.
    const kept = join(this.dir, `write-journal-${j.id}-interrupted.json`);
    await fsp.rename(this.journalFile, kept).catch(() => undefined);
    return {
      outcome: 'needs-attention',
      journal: j,
      message:
        `A ${j.kind} started ${j.startedAt} was interrupted, and the library has changed since (Rekordbox probably saved). ` +
        `It was left as it is. If Rekordbox shows problems, restore the backup "${basename(j.backupDir)}" with repair_library. Details: ${kept}`,
      removedTempFiles,
    };
  }

  /** Deletes temporary files left by an interrupted write. Returns their paths. */
  private async removeTempFiles(): Promise<string[]> {
    const removed: string[] = [];
    for (const dir of [this.location.dataDir, this.dir]) {
      let names: string[];
      try {
        names = await fsp.readdir(dir);
      } catch {
        continue;
      }
      for (const n of names) {
        if (!TMP_RE.test(n)) continue;
        // A fresh temp file may belong to a write still running in another
        // process (e.g. the Stream Deck plugin); only sweep stale ones.
        const st = await fsp.stat(join(dir, n)).catch(() => null);
        if (!st || Date.now() - st.mtimeMs < 10 * 60_000) continue;
        await fsp.rm(join(dir, n), { force: true });
        removed.push(join(dir, n));
      }
    }
    return removed;
  }

  /** Backups on disk, newest first. */
  async listBackups(): Promise<BackupInfo[]> {
    let names: string[];
    try {
      names = await fsp.readdir(this.backupsDir);
    } catch {
      return [];
    }
    const out: BackupInfo[] = [];
    for (const name of names.sort().reverse()) {
      const dir = join(this.backupsDir, name);
      const db = join(dir, 'master.db');
      const st = await fsp.stat(db).catch(() => null);
      if (!st) continue;
      let meta: { createdAt?: string; label?: string; editId?: string } = {};
      try {
        meta = JSON.parse(await fsp.readFile(join(dir, 'backup.json'), 'utf8'));
      } catch {
        // older or partial backup
      }
      out.push({ name, dir, createdAt: meta.createdAt ?? null, label: meta.label ?? null, editId: meta.editId ?? null, bytes: st.size });
    }
    return out;
  }

  /**
   * Puts a backup back as the live library (Rekordbox must be closed). The
   * current library is backed up first, so this can be reverted too.
   */
  restoreBackup(name: string): Promise<{ restored: BackupInfo; safetyBackup: string }> {
    return this.exclusive(async () => {
      this.assertWritable();
      await this.recoverLocked();
      const b = (await this.listBackups()).find((x) => x.name === name);
      if (!b) throw new EditError(`No backup called "${name}".`);
      if (await this.isRunning()) throw new RekordboxRunningError();
      const [db, wal] = await Promise.all([fsp.readFile(join(b.dir, 'master.db')), readOpt(join(b.dir, 'master.db-wal'))]);
      try {
        decryptDatabase(db, wal);
      } catch {
        throw new EditError('That backup cannot be read, so it was not restored. Nothing was changed.');
      }
      const state = await this.readState();
      const id = randomUUID().slice(0, 8);
      const safetyBackup = await this.backup(state, id, 'before-restore', { requireReadable: false }, await this.currentAnlz([b.dir]));
      const after = await this.backupHashes(b.dir);
      await this.writeJournal({
        version: 1,
        kind: 'restore',
        id,
        startedAt: new Date().toISOString(),
        library: this.paths.db,
        backupDir: safetyBackup,
        before: { db: sha(state.db), wal: shaOpt(state.wal), xml: shaOpt(state.xml) },
        after: { db: after.db, xml: after.xml ?? shaOpt(state.xml) },
      });
      try {
        await this.restoreFrom(b.dir);
      } catch (e) {
        if (e instanceof SimulatedCrash) throw e;
        await this.restoreFrom(safetyBackup).then(() => this.clearJournal(), () => undefined);
        throw e;
      }
      await this.clearJournal();
      return { restored: b, safetyBackup };
    });
  }

  async status(): Promise<{ rekordboxRunning: boolean; canWrite: boolean; backupsDir: string; edits: number; lastEdit: EditRecord | null }> {
    const running = await this.isRunning();
    const history = await this.history();
    const live = history.filter((h) => !h.undoneAt);
    return { rekordboxRunning: running, canWrite: !running && !this.readOnly, backupsDir: this.backupsDir, edits: live.length, lastEdit: live[live.length - 1] ?? null };
  }
}

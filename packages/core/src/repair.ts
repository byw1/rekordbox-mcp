/**
 * "Repair my library": a health check of the library files themselves (not
 * the music metadata, see library_health for that) plus the few fixes that
 * are safe to offer: finish or undo an interrupted write, sweep temporary
 * files, and restore a verified backup.
 */
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import type { BackupInfo, LibraryEditor, RecoveryReport } from './editor.js';
import { decryptDatabase, DecryptError } from './sqlcipher.js';
import { MemoryDatabase } from './sqlite.js';

export type RepairStatus = 'ok' | 'warn' | 'fail';
export type RepairAction = 'recover_interrupted_write' | 'restore_backup';

export interface RepairCheck {
  id: string;
  label: string;
  status: RepairStatus;
  detail: string;
  /** A fix this tool can apply, if any */
  fix?: RepairAction;
}

export interface RepairReport {
  ok: boolean;
  headline: string;
  checks: RepairCheck[];
  backups: BackupInfo[];
  rekordboxRunning: boolean;
}

interface Orphans {
  playlistEntries: number;
  historyEntries: number;
  cues: number;
  myTags: number;
}

function countOrphans(db: MemoryDatabase): Orphans {
  const tables = new Set(db.tables());
  const has = (t: string, ...cols: string[]) => tables.has(t) && cols.every((c) => db.columns(t).includes(c));
  const live = (t: string) => (db.columns(t).includes('rb_local_deleted') ? 'COALESCE(x.rb_local_deleted,0)=0' : '1=1');
  const content = has('djmdContent', 'ID') ? `SELECT ID FROM djmdContent c WHERE ${db.columns('djmdContent').includes('rb_local_deleted') ? 'COALESCE(c.rb_local_deleted,0)=0' : '1=1'}` : null;
  const count = (t: string, col: string): number => {
    if (!content || !has(t, col)) return 0;
    return Number(db.get<{ N: number }>(`SELECT COUNT(*) AS N FROM "${t}" x WHERE ${live(t)} AND x."${col}" NOT IN (${content})`)?.N ?? 0);
  };
  return {
    playlistEntries: count('djmdSongPlaylist', 'ContentID'),
    historyEntries: count('djmdSongHistory', 'ContentID'),
    cues: count('djmdCue', 'ContentID'),
    myTags: count('djmdSongMyTag', 'ContentID'),
  };
}

/** Checks the library files. Reads only; changes nothing. */
export async function checkLibraryFiles(editor: LibraryEditor): Promise<RepairReport> {
  const checks: RepairCheck[] = [];
  const add = (c: RepairCheck): void => void checks.push(c);
  const { dbPath, dataDir } = editor.location;
  const rekordboxRunning = (await editor.status()).rekordboxRunning;

  const journal = await editor.pendingJournal();
  if (journal) {
    add({ id: 'journal', label: 'Interrupted change', status: 'fail', detail: `A ${journal.kind} started ${journal.startedAt} did not finish. Repair finishes it or puts the library back as it was.`, fix: 'recover_interrupted_write' });
  } else {
    add({ id: 'journal', label: 'Interrupted change', status: 'ok', detail: 'None' });
  }

  const names = await fsp.readdir(dataDir).catch(() => [] as string[]);
  const temps = names.filter((n) => /\.rbc-\d+-\d+\.tmp$/.test(n));
  add({ id: 'temp', label: 'Leftover temporary files', status: temps.length ? 'warn' : 'ok', detail: temps.length ? `${temps.length} left by an interrupted write (repair removes them once they are 10 minutes old)` : 'None', fix: temps.length ? 'recover_interrupted_write' : undefined });

  let db: Buffer | null = null;
  let wal: Buffer | null = null;
  try {
    db = await fsp.readFile(dbPath);
    wal = await fsp.readFile(`${dbPath}-wal`).catch(() => null);
  } catch (e) {
    add({ id: 'file', label: 'Library file', status: 'fail', detail: `Can't read ${dbPath}: ${(e as Error).message}`, fix: 'restore_backup' });
  }

  if (db) {
    add({ id: 'file', label: 'Library file', status: 'ok', detail: `${(db.length / 1e6).toFixed(1)} MB${wal?.length ? ` + ${(wal.length / 1e6).toFixed(1)} MB of unsaved Rekordbox changes (WAL)` : ''}` });
    let image: Uint8Array | null = null;
    try {
      const dec = decryptDatabase(db, wal);
      image = dec.bytes;
      add({ id: 'unlock', label: 'Unlocks and passes its integrity seal', status: 'ok', detail: `${dec.pageCount} pages${dec.walPages ? `, ${dec.walPages} from the WAL` : ''}` });
      if (wal?.length && !dec.walPages) {
        add({ id: 'wal', label: 'Rekordbox WAL file', status: 'warn', detail: 'Present but holds no complete changes (Rekordbox may be mid-save, or it is damaged). It is ignored when reading.' });
      }
    } catch (e) {
      const page1 = e instanceof DecryptError && /unlock/.test(e.message);
      add({
        id: 'unlock',
        label: 'Unlocks and passes its integrity seal',
        status: 'fail',
        detail: page1 ? 'The library could not be unlocked. A new Rekordbox version may use a different key; please report it.' : `${(e as Error).message} If Rekordbox is open and saving, try again in a moment; otherwise restore a backup.`,
        fix: page1 ? undefined : 'restore_backup',
      });
    }
    if (image) {
      let mem: MemoryDatabase | null = null;
      try {
        mem = await MemoryDatabase.fromBytes(image);
        const rows = mem.all<{ integrity_check: string }>('PRAGMA integrity_check(20)').map((r) => r.integrity_check);
        const healthy = rows.length === 1 && rows[0] === 'ok';
        add({ id: 'sqlite', label: 'Database structure', status: healthy ? 'ok' : 'fail', detail: healthy ? 'No damage found' : `Damaged: ${rows.slice(0, 3).join('; ')}`, fix: healthy ? undefined : 'restore_backup' });
        const o = countOrphans(mem);
        const total = o.playlistEntries + o.historyEntries + o.cues + o.myTags;
        add({
          id: 'orphans',
          label: 'Links to missing tracks',
          status: total ? 'warn' : 'ok',
          detail: total
            ? `${o.playlistEntries} playlist entries, ${o.historyEntries} history entries, ${o.cues} cues and ${o.myTags} My Tag links point at tracks that are gone. Harmless; Rekordbox Companion skips them.`
            : 'None',
        });
      } catch (e) {
        add({ id: 'sqlite', label: 'Database structure', status: 'fail', detail: `Could not open the database: ${(e as Error).message}`, fix: 'restore_backup' });
      } finally {
        mem?.close();
      }
    }
  }

  const backups = await editor.listBackups();
  let verified = 0;
  for (const b of backups.slice(0, 3)) {
    try {
      decryptDatabase(await fsp.readFile(join(b.dir, 'master.db')), await fsp.readFile(join(b.dir, 'master.db-wal')).catch(() => null));
      verified++;
    } catch {
      // counted as unverified
    }
  }
  add({
    id: 'backups',
    label: 'Backups',
    status: backups.length ? (verified === Math.min(3, backups.length) ? 'ok' : 'warn') : 'warn',
    detail: backups.length
      ? `${backups.length} kept in ${editor.backupsDir}; newest ${backups[0]!.createdAt ?? backups[0]!.name}${verified < Math.min(3, backups.length) ? `; only ${verified} of the newest ${Math.min(3, backups.length)} could be read` : ''}`
      : 'None yet. One is made before every change; Rekordbox also keeps its own in its backup folder.',
  });
  add({ id: 'rekordbox', label: 'Rekordbox', status: 'ok', detail: rekordboxRunning ? 'Open (close it before repairing or restoring)' : 'Closed' });

  const failed = checks.filter((c) => c.status === 'fail');
  return {
    ok: failed.length === 0,
    headline: failed.length ? `${failed.length} problem${failed.length > 1 ? 's' : ''} found: ${failed.map((c) => c.label.toLowerCase()).join(', ')}` : 'Library files look healthy',
    checks,
    backups,
    rekordboxRunning,
  };
}

export type { RecoveryReport };

/**
 * The shareable library check: runs our reader and one write-and-undo round
 * trip on a temporary copy of the library, and sums it up in a report with no
 * names in it. DJs can post it to GitHub from a pre-filled form; accepted
 * reports appear on the compatibility page.
 *
 * What makes it anonymous:
 * - counts are rounded, so a report can't be matched to a known library
 * - every field is a number, a yes/no, or a word from a fixed list. The same
 *   strict parser builds the report here and reads it again on GitHub, so
 *   nothing else can get in at either end.
 */
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryEditor } from './editor.js';
import { RekordboxLibrary } from './library.js';
import { hostEnv, type HostEnv } from './problems.js';
import { readOnlyFromEnv } from './readonly.js';

/** Every check, in the order it runs. */
export const LIBRARY_CHECKS = {
  opens: 'Opens and unlocks',
  tracks: 'Every track loads',
  playlists: 'Playlists and folders load',
  history: 'Play history loads',
  cues: 'Hot cues and memory cues load',
  analysis: 'Beat grids and waveforms load',
  search: 'Search works',
  'write-preview': 'Previewing a change writes nothing',
  'write-apply': 'A change is written and reads back',
  'write-undo': 'Undo restores the library',
} as const;
export type LibraryCheckId = keyof typeof LIBRARY_CHECKS;

export type CheckOutcome = 'ok' | 'fail' | 'skipped';

export interface LibraryCheckReport {
  format: 1;
  /** e.g. "7.3.0"; null when it couldn't be found */
  rekordbox: string | null;
  os: 'macOS' | 'Windows' | 'Linux';
  arch: 'arm64' | 'x64' | 'other';
  companion: string;
  at: string;
  library: { tracks: number; playlists: number; smartPlaylists: number; historySessions: number; dbVersion: string | null; sizeMB: number; hadWal: boolean };
  timings: { open: number; apply: number | null };
  schema: { tables: number; newTables: string[] };
  checks: Partial<Record<LibraryCheckId, CheckOutcome>>;
}

const KNOWN_TABLES = new Set(
  ('agentNotification agentNotificationLog agentRegistry cloudAgentRegistry contentActiveCensor contentCue contentFile djmdActiveCensor djmdAlbum djmdArtist djmdCategory djmdCloudExportPlaylist ' +
    'djmdCloudExportSongPlaylist djmdCloudFilterPlaylist djmdCloudProperty djmdColor djmdContent djmdCue djmdDevice djmdFutureFeature djmdGenre djmdHistory djmdHotCueBanklist djmdKey djmdLabel ' +
    'djmdMenuItems djmdMixerParam djmdMyTag djmdPlaylist djmdProperty djmdRecommendLike djmdRelatedTracks djmdSampler djmdSharedPlaylist djmdSharedPlaylistUser djmdSongHistory djmdSongHotCueBanklist ' +
    'djmdSongMyTag djmdSongPlaylist djmdSongRelatedTracks djmdSongSampler djmdSongTagList djmdSort hotCueBanklistCue imageFile settingFile sqlite_sequence uuidIDMap').split(' '),
);
/** Rekordbox's own table names only; anything else is left out. */
const TABLE_NAME = /^(djmd|content|agent|cloud|hotCue|image|setting|uuid)[A-Za-z]{0,40}$/;
const VERSION = /^\d{1,2}(\.\d{1,3}){1,3}$/;

/** Two significant digits: 12,431 → 12,000. Small counts become 0 or 10. */
export function roundCount(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n < 10) return 10;
  const p = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / p) * p;
}

/** The installed Rekordbox version, if it can be read; only trusted when one version is found. */
export function rekordboxVersion(env: HostEnv = hostEnv()): string | null {
  const found = new Set<string>();
  if (env.platform === 'darwin') {
    for (const root of ['/Applications', `${env.home}/Applications`]) {
      for (const name of env.list(root)) {
        if (!/^rekordbox/i.test(name)) continue;
        const app = /\.app$/i.test(name) ? `${root}/${name}` : `${root}/${name}/rekordbox.app`;
        const v = /<key>CFBundleShortVersionString<\/key>\s*<string>([\d.]+)<\/string>/.exec(env.read(`${app}/Contents/Info.plist`) ?? '')?.[1];
        if (v && VERSION.test(v)) found.add(v);
      }
    }
  } else if (env.platform === 'win32') {
    for (const pf of env.programFiles) {
      for (const vendor of ['Pioneer', 'AlphaTheta', 'rekordbox']) {
        const dir = join(pf, vendor);
        for (const name of env.list(dir)) {
          for (const n of [name, ...(/^rekordbox/i.test(name) ? env.list(join(dir, name)) : [])]) {
            const v = /^rekordbox[ _]?(\d{1,2}(?:\.\d{1,3}){1,3})$/i.exec(n)?.[1];
            if (v) found.add(v);
          }
        }
      }
    }
  }
  return found.size === 1 ? [...found][0]! : null;
}

export interface LibraryCheckOptions {
  companion: string;
  /** What the DJ said, when the version can't be read from the app */
  rekordbox?: string | null;
  /** Test a change and its undo on the copy (default: yes, unless read-only mode is on) */
  writeTest?: boolean;
  env?: HostEnv;
  now?: Date;
}

/** Runs the check on a temporary copy. The library itself is only ever read. */
export async function checkLibraryCopy(lib: RekordboxLibrary, opts: LibraryCheckOptions): Promise<LibraryCheckReport> {
  const env = opts.env ?? hostEnv();
  const work = await fsp.mkdtemp(join(tmpdir(), 'rbc-check-'));
  const checks: Partial<Record<LibraryCheckId, CheckOutcome>> = {};
  const run = async (id: LibraryCheckId, fn: () => Promise<boolean> | boolean): Promise<void> => {
    try {
      checks[id] = (await fn()) ? 'ok' : 'fail';
    } catch {
      checks[id] = 'fail';
    }
  };
  let copy: RekordboxLibrary | null = null;
  try {
    const db = join(work, 'master.db');
    let sizeMB = 0;
    let hadWal = false;
    let openMs = 0;
    // Rekordbox may save between the two copies; a fresh pair fixes that.
    for (let attempt = 0; attempt < 3 && !copy; attempt++) {
      await fsp.copyFile(lib.location.dbPath, db);
      hadWal = await fsp.copyFile(`${lib.location.dbPath}-wal`, `${db}-wal`).then(() => true, () => false);
      if (!hadWal) await fsp.rm(`${db}-wal`, { force: true });
      sizeMB = Math.round((await fsp.stat(db)).size / 1e6);
      const t = performance.now();
      copy = await RekordboxLibrary.openFile(db, work).catch(() => null);
      openMs = Math.round(performance.now() - t);
    }
    checks.opens = copy ? 'ok' : 'fail';
    const stats = copy?.stats() ?? null;
    let tables: string[] = [];
    let applyMs: number | null = null;
    if (copy && stats) {
      const c = copy;
      await run('tracks', () => c.allTracks().length === stats.tracks);
      await run('playlists', () => c.playlistList().every((p) => Array.isArray(c.playlistTracks(p.id))));
      await run('history', () => c.histories().every((h) => Array.isArray(c.historyTracks(h.id))));
      await run('cues', () => c.allTracks().every((t) => Array.isArray(c.cues(t.id))));
      // Analysis files stay where they are and are only read, through the real library.
      const sample = lib.allTracks().filter((t) => t.analysed).slice(0, 25);
      let found = 0;
      let parsed = 0;
      for (const t of sample) {
        const a = await lib.analysis(t.id).catch(() => undefined);
        if (a === null) continue;
        found++;
        if (a?.beats?.length) parsed++;
      }
      checks.analysis = !found ? 'skipped' : parsed ? 'ok' : 'fail';
      await run('search', () => {
        const t = c.allTracks().find((x) => /[a-z]{4}/i.test(x.title));
        const word = t && /[a-z]{4,}/i.exec(t.title)?.[0];
        return !word || c.search({ text: word, limit: 5 }).tracks.length > 0;
      });
      await c.ready().then(() => (tables = c.schema().map((x) => x.table)), () => undefined);
      const first = c.allTracks()[0];
      if ((opts.writeTest ?? !readOnlyFromEnv()) && first) {
        const editor = new LibraryEditor({ dbPath: db, dataDir: work, source: 'override' }, { dir: join(work, 'companion'), isRunning: async () => false, readOnly: false });
        const name = 'Rekordbox Companion check';
        const rating = first.rating === 5 ? 4 : 5;
        let planId = '';
        await run('write-preview', async () => {
          const before = await fsp.readFile(db);
          planId = (await editor.preview([{ op: 'createPlaylist', name, trackIds: [first.id] }, { op: 'setRating', trackIds: [first.id], rating }])).id;
          return before.equals(await fsp.readFile(db));
        });
        const reopen = async (test: (l: RekordboxLibrary) => boolean): Promise<boolean> => {
          const l = await RekordboxLibrary.openFile(db, work);
          try {
            return test(l);
          } finally {
            l.close();
          }
        };
        await run('write-apply', async () => {
          const t = performance.now();
          await editor.apply(planId);
          applyMs = Math.round(performance.now() - t);
          return reopen((l) => l.track(first.id)?.rating === rating && l.stats().playlists === stats.playlists + 1 && l.stats().tracks === stats.tracks);
        });
        await run('write-undo', async () => {
          await editor.undo();
          return reopen((l) => l.track(first.id)?.rating === first.rating && l.stats().playlists === stats.playlists && l.stats().tracks === stats.tracks);
        });
      } else {
        for (const id of ['write-preview', 'write-apply', 'write-undo'] as const) checks[id] = 'skipped';
      }
    }
    return parseLibraryCheck({
      format: 1,
      rekordbox: opts.rekordbox?.trim() || rekordboxVersion(env),
      os: env.platform === 'darwin' ? 'macOS' : env.platform === 'win32' ? 'Windows' : 'Linux',
      arch: process.arch === 'arm64' || process.arch === 'x64' ? process.arch : 'other',
      companion: opts.companion,
      at: (opts.now ?? new Date()).toISOString().slice(0, 10),
      library: {
        tracks: stats?.tracks ?? 0,
        playlists: stats?.playlists ?? 0,
        smartPlaylists: stats?.smartPlaylists ?? 0,
        historySessions: stats?.historySessions ?? 0,
        dbVersion: stats?.rekordboxDbVersion ?? null,
        sizeMB,
        hadWal,
      },
      timings: { open: openMs, apply: applyMs },
      schema: { tables: tables.length, newTables: tables.filter((x) => !KNOWN_TABLES.has(x)) },
      checks,
    });
  } finally {
    copy?.close();
    await fsp.rm(work, { recursive: true, force: true });
  }
}

/**
 * Rebuilds a report from untrusted JSON, field by field. Unknown fields are
 * dropped and counts are rounded; a value of the wrong kind throws.
 */
export function parseLibraryCheck(input: unknown): LibraryCheckReport {
  const bad = (what: string): never => {
    throw new Error(`Not a library check report: ${what}`);
  };
  const obj = (v: unknown, what: string): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(what));
  const num = (v: unknown, what: string, max = 1e7): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : bad(what));
  const oneOf = <T extends string>(v: unknown, list: readonly T[], what: string): T => (list.includes(v as T) ? (v as T) : bad(what));
  const match = (v: unknown, re: RegExp, what: string): string => (typeof v === 'string' && re.test(v) ? v : bad(what));

  const r = obj(input, 'no data');
  if (r.format !== 1) bad('format');
  const lib = obj(r.library, 'library');
  const tim = obj(r.timings, 'timings');
  const sch = obj(r.schema, 'schema');
  const given = obj(r.checks, 'checks');
  const checks: Partial<Record<LibraryCheckId, CheckOutcome>> = {};
  for (const id of Object.keys(LIBRARY_CHECKS) as LibraryCheckId[]) {
    if (Object.hasOwn(given, id)) checks[id] = oneOf(given[id], ['ok', 'fail', 'skipped'] as const, `check ${id}`);
  }
  if (!checks.opens) bad('checks');
  const at = match(r.at, /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'date');
  return {
    format: 1,
    rekordbox: r.rekordbox === null || r.rekordbox === undefined ? null : match(r.rekordbox, VERSION, 'Rekordbox version'),
    os: oneOf(r.os, ['macOS', 'Windows', 'Linux'] as const, 'computer'),
    arch: oneOf(r.arch, ['arm64', 'x64', 'other'] as const, 'processor'),
    companion: match(r.companion, /^\d{1,3}\.\d{1,3}\.\d{1,3}(-[a-z0-9.]{1,20})?$/, 'app version'),
    at,
    library: {
      tracks: roundCount(num(lib.tracks, 'tracks')),
      playlists: roundCount(num(lib.playlists, 'playlists')),
      smartPlaylists: roundCount(num(lib.smartPlaylists, 'smart playlists')),
      historySessions: roundCount(num(lib.historySessions, 'sessions')),
      dbVersion: lib.dbVersion === null || lib.dbVersion === undefined ? null : match(lib.dbVersion, /^\d{1,6}$/, 'database version'),
      sizeMB: roundCount(num(lib.sizeMB, 'size')),
      hadWal: typeof lib.hadWal === 'boolean' ? lib.hadWal : bad('hadWal'),
    },
    timings: { open: num(tim.open, 'open time'), apply: tim.apply === null || tim.apply === undefined ? null : num(tim.apply, 'write time') },
    schema: {
      tables: num(sch.tables, 'tables', 1000),
      newTables: Array.isArray(sch.newTables) ? sch.newTables.filter((x): x is string => typeof x === 'string' && TABLE_NAME.test(x)).slice(0, 40) : bad('new tables'),
    },
    checks,
  };
}

export function checkTotals(r: LibraryCheckReport): { passed: number; failed: number; skipped: number } {
  const v = Object.values(r.checks);
  return { passed: v.filter((x) => x === 'ok').length, failed: v.filter((x) => x === 'fail').length, skipped: v.filter((x) => x === 'skipped').length };
}

/** A GitHub form with the report filled in. Nothing is posted until the DJ presses Submit there. */
export function libraryCheckUrl(repo: string, r: LibraryCheckReport): string {
  const t = checkTotals(r);
  const title = `Library check: Rekordbox ${r.rekordbox ?? 'version unknown'} on ${r.os}, ${t.failed ? `${t.failed} failed` : `${t.passed} passed`}`;
  return `https://github.com/${repo}/issues/new?template=library_check.yml&title=${encodeURIComponent(title)}&report=${encodeURIComponent(JSON.stringify(r))}`;
}

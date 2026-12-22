/**
 * First-run setup check: everything a DJ (or support) needs to know about
 * whether Rekordbox Companion can see their library, as a short checklist.
 */
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { DEMO_NOTE, isDemoLibrary } from './demo.js';
import { RekordboxLibrary, type LibraryStats } from './library.js';
import { analysisRoot, companionDir, locateLibrary, type LibraryLocation } from './locate.js';
import { explainError, explainMissingLibrary, hostEnv, installedRekordbox, type FriendlyProblem, type HostEnv } from './problems.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface SetupCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface SetupReport {
  /** True when the library loaded and everything essential works */
  ok: boolean;
  /** One line for the top of the panel, e.g. "Library connected · 12,431 tracks" */
  headline: string;
  /** The blocking problem, if any */
  problem: FriendlyProblem | null;
  checks: SetupCheck[];
  stats: LibraryStats | null;
  location: LibraryLocation | null;
}

export interface DiagnoseOptions {
  /** Optional library location override (path to master.db or its folder) */
  path?: string | null;
  /** Use an already-open library instead of loading one (faster, same answer) */
  library?: RekordboxLibrary | null;
  /** Folder where saved sets live (defaults to the shared companion folder) */
  companionDir?: string;
  env?: HostEnv;
}

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

export async function diagnoseSetup(opts: DiagnoseOptions = {}): Promise<SetupReport> {
  const env = opts.env ?? hostEnv();
  const checks: SetupCheck[] = [];
  const add = (id: string, label: string, status: CheckStatus, detail: string): void => void checks.push({ id, label, status, detail });

  const supported = env.platform === 'darwin' || env.platform === 'win32' || env.platform === 'linux';
  add('os', 'Computer', supported ? 'ok' : 'warn', `${OS_NAMES[env.platform] ?? env.platform}, Node ${process.versions.node}`);

  const installed = installedRekordbox(env);
  if (installed.length) add('rekordbox', 'Rekordbox app', 'ok', installed.join(', '));
  else if (supported && env.platform !== 'linux') add('rekordbox', 'Rekordbox app', 'warn', 'Not found in the usual place (fine if it is installed somewhere else)');

  let location: LibraryLocation | null = opts.library?.location ?? null;
  let problem: FriendlyProblem | null = null;
  if (!location) {
    location = locateLibrary(opts.path);
    if (!location) problem = explainMissingLibrary(opts.path, env);
  }
  if (location) {
    const how = location.source === 'override' ? 'from your settings' : location.source === 'options.json' ? 'from Rekordbox settings' : location.device ? 'USB stick or SD card' : location.source === 'scan' ? 'found on this computer' : 'default location';
    if (isDemoLibrary(location.dbPath)) add('found', 'Demo library', 'ok', DEMO_NOTE);
    else add('found', 'Library found', 'ok', `${location.dbPath} (${how})`);
  } else {
    add('found', 'Library found', 'fail', problem!.title);
  }

  let stats: LibraryStats | null = null;
  if (location) {
    try {
      const lib = opts.library ?? (await RekordboxLibrary.open({ path: location.dbPath }));
      stats = lib.stats();
      add('unlock', 'Library unlocked', 'ok', `Loaded in ${stats.loadMs} ms${stats.rekordboxDbVersion ? ` · database version ${stats.rekordboxDbVersion}` : ''}`);
      add('tracks', 'Tracks', stats.tracks ? 'ok' : 'warn', stats.tracks ? `${stats.tracks.toLocaleString('en-US')} tracks · ${stats.playlists} playlists · ${stats.historySessions} gigs in history` : 'Your collection is empty. Add some music in Rekordbox.');
      if (stats.tracks) {
        const needs = stats.unanalysed + stats.withoutKey;
        add(
          'analysis',
          'Analysis',
          needs ? 'warn' : 'ok',
          needs ? `${stats.unanalysed} tracks not analysed, ${stats.withoutKey} without a key. Analyse them in Rekordbox for better mixing suggestions.` : 'Every track has BPM and key',
        );
      }
      const anlz = join(analysisRoot(location), 'PIONEER', 'USBANLZ');
      const hasAnlz = await fsp.stat(anlz).then((s) => s.isDirectory(), () => false);
      add('waveforms', 'Waveforms and cues', hasAnlz ? 'ok' : 'warn', hasAnlz ? 'Analysis files found' : 'No analysis folder found, so waveforms and phrases will be missing. Analyse a track in Rekordbox to create it.');
      add('live', 'Live updates', 'ok', stats.includesUncheckpointedChanges ? 'Rekordbox looks open; changes show up within seconds' : 'Changes show up a few seconds after Rekordbox saves');
    } catch (e) {
      problem = explainError(e, env);
      add('unlock', 'Library unlocked', 'fail', problem.title);
    }
  }

  const dir = opts.companionDir ?? companionDir();
  try {
    await fsp.mkdir(join(dir, 'sets'), { recursive: true });
    const probe = join(dir, `.write-test-${process.pid}`);
    await fsp.writeFile(probe, 'ok');
    await fsp.rm(probe, { force: true });
    add('sets', 'Saved sets folder', 'ok', `${dir} (shared with the Stream Deck plugin)`);
  } catch (e) {
    add('sets', 'Saved sets folder', 'warn', `Can't write to ${dir}: ${(e as Error).message}. Saving sets won't work.`);
  }

  const ok = !!stats && !problem;
  const headline = ok
    ? `Library connected · ${stats!.tracks.toLocaleString('en-US')} tracks`
    : problem
      ? problem.title
      : 'Library not connected';
  return { ok, headline, problem, checks, stats, location };
}

/** A compact plain-text version of the report, for logs and for the model. */
export function reportText(r: SetupReport): string {
  const mark: Record<CheckStatus, string> = { ok: '✓', warn: '!', fail: '✗' };
  const lines = [r.headline, ...r.checks.map((c) => `${mark[c.status]} ${c.label}: ${c.detail}`)];
  if (r.problem?.fix) lines.push(`What to do: ${r.problem.fix}`);
  return lines.join('\n');
}

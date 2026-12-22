/**
 * Every Rekordbox library this computer can see: the main one, any library
 * kept on an external drive, and exported USB/SD sticks. The DJ picks one in
 * the panel; the choice is remembered in the shared companion folder so the
 * Claude extension and the Stream Deck plugin agree.
 */
import { promises as fsp, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DEMO_NAME, demoDbPath } from './demo.js';
import { companionDir, defaultDataDir, cleanUserPath, linuxLibraryFolders } from './locate.js';
import { hostEnv, optionsDbPath, type HostEnv } from './problems.js';

export type LibraryKind = 'computer' | 'drive' | 'usb' | 'demo';

export interface LibraryChoice {
  /** Stable id: the path of master.db, or the drive root for USB exports */
  id: string;
  /** Friendly name, e.g. "This Mac", "SSD-GIGS", "USB: PIONEER-32" */
  name: string;
  kind: LibraryKind;
  /** master.db path (computer/drive) or drive root (usb) */
  path: string;
  /**
   * True for USB exports on a Mac or PC: browse them with usb_library, the main library stays open.
   * On Linux, where there is usually no main library, a stick can be opened as the library (read-only).
   */
  browseOnly: boolean;
  /** Last modified, ISO */
  modified: string | null;
  /** Where it came from */
  found: 'rekordbox-settings' | 'default' | 'scan' | 'chosen' | 'setting';
}

export interface LibraryScanOptions {
  env?: HostEnv;
  /** Folder holding library-choice.json (defaults to the companion folder) */
  dir?: string;
  /** The "library location" setting, if any */
  override?: string | null;
  /** Folders whose sub-folders are drives (defaults per platform) */
  volumeRoots?: string[];
}

const CHOICE_FILE = 'library-choice.json';

function modified(p: string): string | null {
  try {
    return statSync(p).mtime.toISOString();
  } catch {
    return null;
  }
}

function defaultVolumeRoots(env: HostEnv): string[] {
  if (env.platform === 'darwin') return ['/Volumes'];
  if (env.platform === 'win32') return [];
  return ['/media', '/run/media', '/mnt'];
}

function driveCandidates(env: HostEnv, roots: string[]): string[] {
  const out: string[] = [];
  if (env.platform === 'win32' && !roots.length) {
    for (const c of 'DEFGHIJKLMNOPQRSTUVWXYZ') out.push(`${c}:\\`);
    return out;
  }
  for (const r of roots) {
    for (const name of env.list(r)) {
      const p = join(r, name);
      out.push(p);
      // Linux mounts are often /media/<user>/<drive>
      if (env.platform === 'linux') for (const sub of env.list(p)) out.push(join(p, sub));
    }
  }
  return out;
}

function driveName(root: string): string {
  return root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || root;
}

/** Lists every library and USB export on this computer. Never throws. */
export function findLibraries(opts: LibraryScanOptions = {}): LibraryChoice[] {
  const env = opts.env ?? hostEnv();
  const seen = new Map<string, LibraryChoice>();
  const add = (c: LibraryChoice): void => {
    if (!seen.has(c.id)) seen.set(c.id, c);
  };
  const local = env.platform === 'darwin' ? 'This Mac' : env.platform === 'win32' ? 'This PC' : 'This computer';

  if (opts.override?.trim()) {
    const p = cleanUserPath(opts.override);
    const db = p.toLowerCase().endsWith('.db') ? p : join(p, 'master.db');
    if (env.exists(db)) add({ id: db, name: `Library in settings (${driveName(join(db, '..'))})`, kind: 'computer', path: db, browseOnly: false, modified: modified(db), found: 'setting' });
  }
  const fromOptions = optionsDbPath(env);
  if (fromOptions && env.exists(fromOptions)) {
    const ext = /^\/Volumes\/|^[D-Zd-z]:[\\/]/.test(fromOptions);
    add({ id: fromOptions, name: ext ? `Rekordbox library on ${driveName(fromOptions.split(/[\\/]/).slice(0, 3).join('/'))}` : local, kind: ext ? 'drive' : 'computer', path: fromOptions, browseOnly: false, modified: modified(fromOptions), found: 'rekordbox-settings' });
  }
  const dir = env.platform === 'darwin' ? join(env.home, 'Library', 'Pioneer', 'rekordbox') : env.platform === 'win32' ? join(env.appData, 'Pioneer', 'rekordbox') : defaultDataDir();
  if (dir) {
    const db = join(dir, 'master.db');
    if (env.exists(db)) add({ id: db, name: local, kind: 'computer', path: db, browseOnly: false, modified: modified(db), found: 'default' });
  }

  const drives = driveCandidates(env, opts.volumeRoots ?? defaultVolumeRoots(env));
  if (env.platform === 'linux') {
    for (const folder of linuxLibraryFolders(env.home, drives)) {
      const db = join(folder, 'master.db');
      const drive = drives.filter((d) => folder === d || folder.startsWith(d + '/')).pop();
      if (env.exists(db)) add({ id: db, name: drive ? driveName(drive) : `${local} (${driveName(folder)})`, kind: drive ? 'drive' : 'computer', path: db, browseOnly: false, modified: modified(db), found: 'scan' });
    }
  }

  for (const root of drives) {
    const name = driveName(root);
    // A full Rekordbox 6/7 library kept on an external drive
    for (const rel of [['rekordbox', 'master.db'], ['Pioneer', 'rekordbox', 'master.db'], ['master.db']]) {
      const db = join(root, ...rel);
      if (env.exists(db)) {
        add({ id: db, name, kind: 'drive', path: db, browseOnly: false, modified: modified(db), found: 'scan' });
        break;
      }
    }
    // A USB/SD stick exported for CDJs
    const pdb = join(root, 'PIONEER', 'rekordbox', 'export.pdb');
    if (env.exists(pdb)) add({ id: root, name: `USB: ${name}`, kind: 'usb', path: root, browseOnly: env.platform !== 'linux', modified: modified(pdb), found: 'scan' });
  }
  return [...seen.values()];
}

/** The made-up demo library, offered next to the real ones. Choosing it builds it if needed. */
export function demoChoice(): LibraryChoice {
  const db = demoDbPath();
  return { id: db, name: DEMO_NAME, kind: 'demo', path: db, browseOnly: false, modified: null, found: 'scan' };
}

/** The library the DJ picked in the panel (master.db path), or null for "find it automatically". */
export function chosenLibrary(dir: string = companionDir()): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, CHOICE_FILE), 'utf8')) as { dbPath?: unknown };
    return typeof raw.dbPath === 'string' && raw.dbPath ? raw.dbPath : null;
  } catch {
    return null;
  }
}

/** Remembers the DJ's pick (null = back to automatic). */
export async function chooseLibrary(dbPath: string | null, dir: string = companionDir()): Promise<void> {
  await fsp.mkdir(dir, { recursive: true });
  const file = join(dir, CHOICE_FILE);
  if (!dbPath) {
    await fsp.rm(file, { force: true });
    return;
  }
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify({ dbPath, chosenAt: new Date().toISOString() }, null, 2));
  await fsp.rename(tmp, file);
}

/** Works out which library path to open: the panel pick (if it still exists), else the setting, else automatic. */
export function effectiveLibraryPath(setting: string | null, dir: string = companionDir()): { path: string | null; chosen: boolean; chosenMissing: string | null } {
  const picked = chosenLibrary(dir);
  if (picked && existsSync(picked)) return { path: picked, chosen: true, chosenMissing: null };
  return { path: setting, chosen: false, chosenMissing: picked };
}

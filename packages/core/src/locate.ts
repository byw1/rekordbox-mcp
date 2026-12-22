/** Finds the Rekordbox library on this computer, without any user input. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LibraryLocation {
  /** Path of `master.db` */
  dbPath: string;
  /** Rekordbox data folder (contains `share/PIONEER/USBANLZ`) */
  dataDir: string;
  /** How we found it */
  source: 'override' | 'options.json' | 'default' | 'scan';
  /** Set when this is a USB stick or SD card exported for CDJs (dbPath is its export.pdb): read-only. */
  device?: { root: string };
}

/** Folder the stored analysis paths (/PIONEER/USBANLZ/…) are relative to. */
export function analysisRoot(loc: LibraryLocation): string {
  return loc.device ? loc.device.root : join(loc.dataDir, 'share');
}

/** The CDJ export on a USB stick or SD card, given its root folder or the export.pdb itself. */
export function locateDevice(path: string, source: LibraryLocation['source'] = 'override'): LibraryLocation | null {
  const pdb = /export\.pdb$/i.test(path) ? path : join(path, 'PIONEER', 'rekordbox', 'export.pdb');
  if (!existsSync(pdb)) return null;
  const dataDir = dirname(pdb);
  return { dbPath: pdb, dataDir, source, device: { root: dirname(dirname(dataDir)) } };
}

function subfolders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}

/** Drives mounted on Linux: /media/<drive>, /media/<user>/<drive>, /run/media/<user>/<drive>, /mnt/<drive>. */
export function linuxDrives(roots: string[] = ['/media', '/run/media', '/mnt']): string[] {
  return roots.flatMap((r) => subfolders(r).flatMap((d) => [d, ...subfolders(d)]));
}

const WINDOWS_LIBRARY = ['AppData', 'Roaming', 'Pioneer', 'rekordbox'];
const MAC_LIBRARY = ['Library', 'Pioneer', 'rekordbox'];

/**
 * Where a library can be on Linux, where Rekordbox itself doesn't run: a
 * folder copied from another computer, Rekordbox under Wine, or a mounted
 * Windows, Mac or external drive. Folders, most likely first; not checked.
 */
export function linuxLibraryFolders(home: string = homedir(), drives: string[] = linuxDrives()): string[] {
  const out = [
    join(home, 'rekordbox'),
    join(home, 'Music', 'rekordbox'),
    join(home, 'Documents', 'rekordbox'),
    join(home, 'Pioneer', 'rekordbox'),
  ];
  const prefixes = [process.env.WINEPREFIX, join(home, '.wine')].filter((p): p is string => !!p);
  prefixes.push(...subfolders(join(home, '.local', 'share', 'bottles', 'bottles')), ...subfolders(join(home, '.var', 'app', 'com.usebottles.bottles', 'data', 'bottles', 'bottles')));
  for (const p of prefixes) for (const user of subfolders(join(p, 'drive_c', 'users'))) out.push(join(user, ...WINDOWS_LIBRARY));
  for (const d of drives) {
    out.push(join(d, 'rekordbox'), join(d, 'Pioneer', 'rekordbox'), d);
    for (const user of subfolders(join(d, 'Users'))) out.push(join(user, ...WINDOWS_LIBRARY), join(user, ...MAC_LIBRARY));
  }
  return [...new Set(out)];
}

/** Folder where Pioneer keeps app data (options.json lives under it). */
export function pioneerAppDir(): string | null {
  const home = homedir();
  if (platform() === 'darwin') return join(home, 'Library', 'Application Support', 'Pioneer');
  if (platform() === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Pioneer');
  return null;
}

/** Default folder holding master.db. */
export function defaultDataDir(): string | null {
  const home = homedir();
  if (platform() === 'darwin') return join(home, 'Library', 'Pioneer', 'rekordbox');
  if (platform() === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Pioneer', 'rekordbox');
  return null;
}

function dbPathFromOptions(): string | null {
  const app = pioneerAppDir();
  if (!app) return null;
  const file = join(app, 'rekordboxAgent', 'storage', 'options.json');
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as { options?: Array<[string, unknown]> };
    for (const entry of data.options ?? []) {
      if (Array.isArray(entry) && entry[0] === 'db-path' && typeof entry[1] === 'string') return entry[1];
    }
  } catch {
    // no options file: fall through to defaults
  }
  return null;
}

/**
 * Locates the library. `override` may be a path to master.db or to the folder
 * containing it (used for the optional "library location" setting).
 */
export function locateLibrary(override?: string | null): LibraryLocation | null {
  if (override && override.trim()) {
    const p = cleanUserPath(override);
    const dbPath = p.toLowerCase().endsWith('.db') ? p : join(p, 'master.db');
    if (existsSync(dbPath)) return { dbPath, dataDir: dirname(dbPath), source: 'override' };
    const device = locateDevice(p);
    if (device) return device;
  }
  const fromOptions = dbPathFromOptions();
  if (fromOptions && existsSync(fromOptions)) {
    return { dbPath: fromOptions, dataDir: dirname(fromOptions), source: 'options.json' };
  }
  const dir = defaultDataDir();
  if (dir) {
    const dbPath = join(dir, 'master.db');
    if (existsSync(dbPath)) return { dbPath, dataDir: dir, source: 'default' };
  }
  if (platform() === 'linux' && !override?.trim()) return locateOnLinux();
  return null;
}

/** Looks in the usual places on Linux: full libraries first, then USB sticks exported for CDJs. */
export function locateOnLinux(home: string = homedir(), drives: string[] = linuxDrives()): LibraryLocation | null {
  for (const dataDir of linuxLibraryFolders(home, drives)) {
    const dbPath = join(dataDir, 'master.db');
    if (existsSync(dbPath)) return { dbPath, dataDir, source: 'scan' };
  }
  for (const d of drives) {
    const device = locateDevice(d, 'scan');
    if (device) return device;
  }
  return null;
}

/** Shared folder for things both the Claude extension and the Stream Deck plugin use. */
export function companionDir(): string {
  const home = homedir();
  if (platform() === 'darwin') return join(home, 'Library', 'Application Support', 'Rekordbox Companion');
  if (platform() === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Rekordbox Companion');
  return join(process.env.XDG_DATA_HOME || join(home, '.local', 'share'), 'rekordbox-companion');
}

/**
 * Tidies a path a person typed or pasted: strips quotes (Windows "Copy as path"),
 * expands ~, and accepts file:// URLs (dragged from Finder/Explorer).
 */
export function cleanUserPath(input: string): string {
  let p = input.trim().replace(/^["']|["']$/g, '').trim();
  if (/^file:\/\//i.test(p)) {
    try { p = fileURLToPath(p); } catch { p = safeDecode(p.replace(/^file:\/\/(localhost)?/i, '')); }
  }
  return p.replace(/^~(?=$|[\\/])/, homedir());
}

/**
 * Turns a track location as stored by Rekordbox into a path this OS can open.
 * Handles file:// URLs (from XML imports) and forward slashes on Windows.
 */
export function toLocalPath(stored: string, os: string = platform()): string {
  if (!stored) return stored;
  let p = stored;
  if (/^file:\/\//i.test(p)) {
    p = safeDecode(p.replace(/^file:\/\/(localhost)?/i, ''));
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
  }
  if (os === 'win32' && /^[A-Za-z]:[\\/]/.test(p)) p = p.replace(/\//g, '\\');
  return p;
}

/** decodeURIComponent that leaves malformed escapes (e.g. "%ZZ") as they are. */
export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s.replace(/%[0-9A-Fa-f]{2}/g, (m) => {
      try { return decodeURIComponent(m); } catch { return m; }
    });
  }
}

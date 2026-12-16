/** Finds the Rekordbox library on this computer, without any user input. */
import { existsSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';

export interface LibraryLocation {
  /** Path of `master.db` */
  dbPath: string;
  /** Rekordbox data folder (contains `share/PIONEER/USBANLZ`) */
  dataDir: string;
  /** How we found it */
  source: 'override' | 'options.json' | 'default';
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
    const p = override.trim().replace(/^~(?=$|[\\/])/, homedir());
    const dbPath = p.toLowerCase().endsWith('.db') ? p : join(p, 'master.db');
    if (existsSync(dbPath)) return { dbPath, dataDir: dirname(dbPath), source: 'override' };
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
  return null;
}

/** Shared folder for things both the Claude extension and the Stream Deck plugin use. */
export function companionDir(): string {
  const home = homedir();
  if (platform() === 'darwin') return join(home, 'Library', 'Application Support', 'Rekordbox Companion');
  if (platform() === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Rekordbox Companion');
  return join(process.env.XDG_DATA_HOME || join(home, '.local', 'share'), 'rekordbox-companion');
}

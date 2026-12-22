/**
 * Plain-language explanations for everything that can go wrong while finding
 * and opening a Rekordbox library. Written for DJs, not developers: every
 * message says what happened and exactly what to do next.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, parse } from 'node:path';

export const ISSUES_URL = 'https://github.com/byw1/rekordbox-mcp/issues/new';

/** A problem the user can act on. */
export interface FriendlyProblem {
  /** Short stable code, e.g. "drive-not-connected" */
  code: string;
  /** One sentence: what happened */
  title: string;
  /** What to do about it */
  fix: string;
  /** A one-click fix the panel can offer (see fixes.ts) */
  action?: FixAction;
}

/** A button that fixes (or re-checks) a problem by calling a tool. */
export interface FixAction {
  /** Button text, e.g. "I closed Rekordbox, apply now" */
  label: string;
  /** Tool to call when pressed */
  tool: string;
  args?: Record<string, unknown>;
}

/** Everything about the machine that the explanations depend on (injectable for tests). */
export interface HostEnv {
  platform: NodeJS.Platform;
  home: string;
  appData: string;
  programFiles: string[];
  exists: (p: string) => boolean;
  list: (dir: string) => string[];
  read: (p: string) => string | null;
}

export function hostEnv(): HostEnv {
  const home = homedir();
  return {
    platform: platform(),
    home,
    appData: process.env.APPDATA || join(home, 'AppData', 'Roaming'),
    programFiles: [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files'].filter((p): p is string => !!p),
    exists: existsSync,
    list: (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    read: (p) => {
      try {
        return readFileSync(p, 'utf8');
      } catch {
        return null;
      }
    },
  };
}

const settingsWhere = 'in Claude under Settings → Extensions → Rekordbox Companion, or in the Stream Deck key settings';

/** Paths Rekordbox uses on this platform. */
export function rekordboxPaths(env: HostEnv): { dataDir: string; appDir: string; optionsFile: string } | null {
  if (env.platform === 'darwin') {
    const appDir = join(env.home, 'Library', 'Application Support', 'Pioneer');
    return { dataDir: join(env.home, 'Library', 'Pioneer', 'rekordbox'), appDir, optionsFile: join(appDir, 'rekordboxAgent', 'storage', 'options.json') };
  }
  if (env.platform === 'win32') {
    const appDir = join(env.appData, 'Pioneer');
    return { dataDir: join(appDir, 'rekordbox'), appDir, optionsFile: join(appDir, 'rekordboxAgent', 'storage', 'options.json') };
  }
  return null;
}

/** Where Rekordbox's own settings say the library is, if anywhere. */
export function optionsDbPath(env: HostEnv): string | null {
  const paths = rekordboxPaths(env);
  const raw = paths && env.read(paths.optionsFile);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as { options?: Array<[string, unknown]> };
    for (const entry of data.options ?? []) {
      if (Array.isArray(entry) && entry[0] === 'db-path' && typeof entry[1] === 'string') return entry[1];
    }
  } catch {
    // unreadable options file: ignore
  }
  return null;
}

/** Installed Rekordbox apps we can see, e.g. ["rekordbox 7"]. */
export function installedRekordbox(env: HostEnv): string[] {
  const found = new Set<string>();
  if (env.platform === 'darwin') {
    for (const root of ['/Applications', join(env.home, 'Applications')]) {
      for (const name of env.list(root)) {
        if (/^rekordbox/i.test(name)) found.add(name.replace(/\.app$/i, ''));
      }
    }
  } else if (env.platform === 'win32') {
    for (const pf of env.programFiles) {
      for (const vendor of ['Pioneer', 'AlphaTheta']) {
        for (const name of env.list(join(pf, vendor))) if (/^rekordbox/i.test(name)) found.add(name);
      }
    }
  }
  return [...found].sort();
}

/** The drive (volume) a path lives on, when it is not the system drive. */
export function externalVolume(p: string, env: HostEnv): { name: string; root: string } | null {
  if (env.platform === 'darwin' || env.platform === 'linux') {
    const m = /^\/Volumes\/([^/]+)/.exec(p) ?? /^\/(?:media|mnt)\/(?:[^/]+\/)?([^/]+)/.exec(p);
    if (m) return { name: m[1]!, root: m[0] };
    return null;
  }
  if (env.platform === 'win32') {
    const m = /^([A-Za-z]):[\\/]/.exec(p);
    if (m && m[1]!.toUpperCase() !== 'C') return { name: `${m[1]!.toUpperCase()}:`, root: `${m[1]!.toUpperCase()}:\\` };
    if (/^\\\\/.test(p)) {
      const root = parse(p).root;
      return { name: root, root };
    }
  }
  return null;
}

function looksLikeRekordbox5(dir: string, env: HostEnv): boolean {
  return env.exists(join(dir, 'datafile.edb')) && !env.exists(join(dir, 'master.db'));
}

function expandHome(p: string, env: HostEnv): string {
  return p.trim().replace(/^~(?=$|[\\/])/, env.home);
}

/**
 * Explains why no library was found. Call only after `locateLibrary` came up
 * empty; the answer is always something the user can act on.
 */
export function explainMissingLibrary(override?: string | null, env: HostEnv = hostEnv()): FriendlyProblem {
  if (env.platform !== 'darwin' && env.platform !== 'win32' && !override?.trim()) {
    return {
      code: 'unsupported-os',
      title: "No Rekordbox library found. Rekordbox doesn't run on this system, so there is nothing to find automatically yet.",
      fix: 'Plug in a USB stick exported from Rekordbox, or copy the "rekordbox" folder from your Mac or PC into your home folder, then ask again. If it is somewhere else, set RBC_LIBRARY_PATH (or --library) to that folder.',
    };
  }

  if (override && override.trim()) {
    const p = expandHome(override, env);
    const isFile = p.toLowerCase().endsWith('.db');
    const dir = isFile ? dirname(p) : p;
    const vol = externalVolume(p, env);
    if (vol && !env.exists(vol.root)) {
      return {
        code: 'drive-not-connected',
        title: `Your library is set to a drive called “${vol.name}”, and it isn't connected right now.`,
        fix: 'Plug the drive in and try again. If you moved your library back to this computer, clear the library location setting.',
      };
    }
    if (!env.exists(dir)) {
      return {
        code: 'override-missing',
        title: `The library location in settings (${p}) doesn't exist.`,
        fix: `Clear the library location ${settingsWhere} so it's found automatically, or pick the folder again.`,
      };
    }
    if (looksLikeRekordbox5(dir, env)) return rekordbox5Problem();
    return {
      code: 'override-no-db',
      title: `The folder in settings (${dir}) doesn't contain a Rekordbox library (master.db) or a USB export.`,
      fix: 'Pick the folder that contains master.db. On a Mac it is usually ~/Library/Pioneer/rekordbox; on Windows, %APPDATA%\\Pioneer\\rekordbox. Or clear the setting to find it automatically.',
    };
  }

  const fromOptions = optionsDbPath(env);
  if (fromOptions && !env.exists(fromOptions)) {
    const vol = externalVolume(fromOptions, env);
    if (vol && !env.exists(vol.root)) {
      return {
        code: 'drive-not-connected',
        title: `Rekordbox keeps your library on a drive called “${vol.name}”, and it isn't connected right now.`,
        fix: 'Plug the drive in, wait for it to appear, then ask again.',
      };
    }
    return {
      code: 'library-moved',
      title: `Rekordbox says your library is at ${fromOptions}, but there's nothing there.`,
      fix: 'Open Rekordbox once so it can find or recreate its library, then ask again.',
    };
  }

  const paths = rekordboxPaths(env)!;
  if (looksLikeRekordbox5(paths.dataDir, env)) return rekordbox5Problem();

  const installed = installedRekordbox(env);
  if (installed.length || env.exists(paths.dataDir) || env.exists(paths.appDir)) {
    return {
      code: 'never-opened',
      title: `${installed[0] ? `${capitalise(installed[0])} is installed` : 'Rekordbox is installed'}, but it hasn't created a library yet.`,
      fix: 'Open Rekordbox once and let it finish starting up (add a track if your collection is empty), then ask again.',
    };
  }

  return {
    code: 'not-installed',
    title: "Rekordbox doesn't seem to be installed on this computer.",
    fix: `Install Rekordbox 6 or 7 from rekordbox.com and open it once. If your library lives somewhere unusual, set its folder ${settingsWhere}.`,
  };
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function rekordbox5Problem(): FriendlyProblem {
  return {
    code: 'rekordbox-5',
    title: 'This looks like a Rekordbox 5 library. Rekordbox Companion works with Rekordbox 6 and 7.',
    fix: 'Update to Rekordbox 6 or 7 (it converts your library automatically the first time it opens), then ask again.',
  };
}

/** Turns any error from opening or reading a library into something a DJ can act on. */
export function explainError(e: unknown, env: Pick<HostEnv, 'platform'> = { platform: platform() }): FriendlyProblem {
  const err = e as { name?: string; message?: string; code?: string; problem?: FriendlyProblem };
  if (err?.problem) return err.problem;
  const msg = String(err?.message ?? e);
  const code = err?.code;

  if (err?.name === 'DecryptError') {
    if (/not encrypted/i.test(msg)) {
      return { code: 'not-a-library', title: "That file isn't a Rekordbox 6 or 7 library.", fix: 'Point the library location at the folder Rekordbox 6/7 uses, or clear it to find it automatically.' };
    }
    if (/integrity check|mid-write/i.test(msg)) {
      return { code: 'busy-saving', title: 'Rekordbox was saving the library at that exact moment.', fix: 'Try again in a few seconds.' };
    }
    if (/too small/i.test(msg)) {
      return { code: 'library-damaged', title: 'The library file is empty or cut short.', fix: 'Open Rekordbox: it will repair or restore the library from its automatic backup. Then ask again.' };
    }
    return {
      code: 'cannot-unlock',
      title: "Rekordbox Companion can't unlock this library. A new Rekordbox version may have changed how it's stored.",
      fix: `Please tell us which Rekordbox version you have at ${ISSUES_URL} so we can add support.`,
    };
  }

  if (code === 'EACCES' || code === 'EPERM') {
    return env.platform === 'darwin'
      ? {
          code: 'permission-denied',
          title: 'Your Mac blocked access to the Rekordbox library.',
          fix: 'Open System Settings → Privacy & Security → Files and Folders (or Full Disk Access), allow Claude and Stream Deck, then ask again. If the library is on an external drive, allow "Removable Volumes".',
        }
      : {
          code: 'permission-denied',
          title: 'Windows blocked access to the Rekordbox library.',
          fix: 'Make sure you are signed in as the same Windows user that runs Rekordbox. If antivirus software is blocking it, allow Claude and Stream Deck.',
        };
  }
  if (code === 'EBUSY') {
    return { code: 'file-locked', title: 'Another program is holding the library file open.', fix: 'Wait a few seconds and try again. If it keeps happening, restart Rekordbox.' };
  }
  if (code === 'ENOENT') {
    return { code: 'library-moved', title: 'The library file disappeared while it was being read (it may have been moved, or a drive was unplugged).', fix: 'Reconnect the drive or open Rekordbox once, then ask again.' };
  }
  if (code === 'ENOMEM' || /out of memory|Array buffer allocation/i.test(msg)) {
    return { code: 'out-of-memory', title: 'The computer ran out of memory while loading the library.', fix: 'Close some apps and try again.' };
  }
  if (err?.name === 'LibraryNotFoundError') {
    return { code: 'not-found', title: msg, fix: '' };
  }
  return { code: 'unexpected', title: `Something unexpected went wrong reading the library: ${msg}`, fix: `Try again. If it keeps happening, please report it at ${ISSUES_URL}.` };
}

/** One readable string: what happened + what to do. */
export function problemText(p: FriendlyProblem): string {
  return p.fix ? `${p.title} ${p.fix}` : p.title;
}

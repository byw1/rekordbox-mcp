/**
 * Demo mode: a made-up library anyone can try without Rekordbox. It is built
 * on this computer the first time (nothing is downloaded), lives in its own
 * folder inside the companion folder, and keeps its own saved sets, backups
 * and undo history, so nothing done in the demo touches a real library.
 *
 * Turn it on with RBC_DEMO=1, or pick "Demo library" with switch_library.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, promises as fsp, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { DEMO_TEMPLATE_GZ } from './demo-template.js';
import { companionDir } from './locate.js';
import { buildSampleLibrary, type SampleLibraryResult } from './sample.js';

/** Bump when the demo library's contents change, so existing copies are rebuilt. */
const DEMO_VERSION = 2;
const DEMO_TRACKS = 400;
const DEMO_GIGS = 12;
const MARKER = 'demo.json';

export const DEMO_NAME = 'Demo library';
export const DEMO_NOTE = 'This is the demo library: made-up tracks, not real music. Nothing done here affects a real Rekordbox library.';

/** True when demo mode was asked for with RBC_DEMO=1 (or true, yes, on). */
export function demoRequested(value: string | undefined = process.env.RBC_DEMO): boolean {
  return /^(1|true|yes|on)$/i.test((value ?? '').trim());
}

/** Everything the demo owns lives in here. */
export function demoDir(dir: string = companionDir()): string {
  return join(dir, 'demo');
}

export function demoDbPath(dir: string = companionDir()): string {
  return join(demoDir(dir), 'library', 'master.db');
}

/** Saved sets, preferences, backups and undo history made while using the demo. */
export function demoStateDir(dir: string = companionDir()): string {
  return join(demoDir(dir), 'state');
}

/** Whether a master.db path is a demo library (it has the demo's marker file next to it). */
export function isDemoLibrary(dbPath: string | null | undefined): boolean {
  return !!dbPath && existsSync(join(dirname(dbPath), MARKER));
}

/** The state folder that goes with a demo library's master.db. */
export function demoStateFor(dbPath: string): string {
  return join(dirname(dbPath), '..', 'state');
}

/** Builds the demo library in memory. Track files point into `musicDir`. */
export function buildDemoLibrary(musicDir: string, today: Date = new Date()): Promise<SampleLibraryResult> {
  return buildSampleLibrary(gunzipSync(Buffer.from(DEMO_TEMPLATE_GZ, 'base64')), { tracks: DEMO_TRACKS, gigs: DEMO_GIGS, seed: 7, musicDir, today, analysis: true });
}

/** A few tracks whose files "went missing", so the clean-up tools have something to find. */
const MISSING = new Set([11, 58, 143, 260]);

const building = new Map<string, Promise<string>>();

/**
 * Makes sure the demo library exists and returns the path of its master.db.
 * The first call builds it (about a second); later calls return at once.
 * `reset` puts it back to how it started.
 */
export function ensureDemoLibrary(opts: { dir?: string; reset?: boolean } = {}): Promise<string> {
  const root = demoDir(opts.dir);
  const running = building.get(root);
  if (running) return running;
  const p = ensure(root, !!opts.reset).finally(() => building.delete(root));
  building.set(root, p);
  return p;
}

async function ensure(root: string, reset: boolean): Promise<string> {
  const lib = join(root, 'library');
  const db = join(lib, 'master.db');
  const marker = join(lib, MARKER);
  if (!reset && existsSync(db) && builtVersion(marker) === DEMO_VERSION) return db;

  // Build next to the final place, then swap it in, so a crash never leaves half a library.
  const music = join(lib, 'Music');
  const res = await buildDemoLibrary(music.replace(/\\/g, '/'));
  const tmp = join(root, `library-${randomUUID()}.tmp`);
  try {
    const made = new Set<string>();
    const put = async (rel: string, data: Buffer | string): Promise<void> => {
      const file = join(tmp, ...rel.split('/'));
      const folder = dirname(file);
      if (!made.has(folder)) {
        await fsp.mkdir(folder, { recursive: true });
        made.add(folder);
      }
      await fsp.writeFile(file, data);
    };
    await put('master.db', res.bytes);
    for (const f of res.files) await put(f.path, f.data);
    // Placeholders with no sound in them, so "is the file there?" checks behave as they would for real.
    const base = music.replace(/\\/g, '/').length + 1;
    for (const [i, path] of res.musicFiles.entries()) {
      const rel = path.slice(base);
      await put(MISSING.has(i + 1) ? `Old laptop/${rel.split('/').pop()}` : `Music/${rel}`, 'Rekordbox Companion demo track (no audio)\n');
    }
    await put(MARKER, JSON.stringify({ version: DEMO_VERSION, builtAt: new Date().toISOString() }));
    await fsp.rm(lib, { recursive: true, force: true });
    await fsp.rename(tmp, lib);
    // Undo history and backups belong to the library that was just replaced.
    for (const f of ['edit-history.json', 'write-journal.json', 'backups']) await fsp.rm(join(root, 'state', f), { recursive: true, force: true });
  } catch (e) {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    // Another app (Claude and Stream Deck can start together) may have finished first.
    if (existsSync(db) && builtVersion(marker) === DEMO_VERSION) return db;
    throw e;
  }
  return db;
}

function builtVersion(marker: string): number | null {
  try {
    return Number((JSON.parse(readFileSync(marker, 'utf8')) as { version?: unknown }).version);
  } catch {
    return null;
  }
}

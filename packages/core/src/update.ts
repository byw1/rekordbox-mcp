/**
 * "Is there a newer version?" check, shared by the Claude extension and the
 * Stream Deck plugin.
 *
 * Privacy: one anonymous GET to GitHub's public releases API, at most once a
 * day, with a generic User-Agent. Nothing about the user or their library is
 * sent. Turned off by the user's setting or RBC_NO_UPDATE_CHECK=1. It never
 * downloads or installs anything; it only says a newer release exists.
 */
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { companionDir } from './locate.js';

export const RELEASES_API = 'https://api.github.com/repos/byw1/rekordbox-mcp/releases/latest';
export const RELEASES_PAGE = 'https://github.com/byw1/rekordbox-mcp/releases/latest';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface UpdateInfo {
  current: string;
  latest: string;
  /** True when `latest` is newer than `current` */
  available: boolean;
  /** Release page to download from */
  url: string;
  checkedAt: string;
}

export interface UpdateCheckOptions {
  /** The running version, e.g. "0.2.0" (a 4-part Stream Deck version is fine) */
  current: string;
  /** Folder for the daily cache (defaults to the shared companion folder) */
  cacheDir?: string;
  /** Re-check even if the cache is fresh */
  force?: boolean;
  /** Injected for tests */
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** Parses "v1.2.3", "1.2.3-beta.1" or "1.2.3.0" into comparable parts. */
export function parseVersion(v: string): { nums: number[]; pre: string | null } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[5] ?? null };
}

/** >0 when a is newer than b, <0 when older, 0 when equal or unparseable. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i]! - pb.nums[i]!;
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1; // 1.0.0 > 1.0.0-beta
  if (pb.pre === null) return -1;
  return pa.pre.localeCompare(pb.pre, 'en', { numeric: true });
}

export function updateCheckDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.RBC_NO_UPDATE_CHECK ?? '').trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false';
}

interface Cache {
  latest: string;
  url: string;
  checkedAt: number;
}

/**
 * Returns what's known about the latest release, or null when the check is
 * off, offline, rate-limited or anything else went wrong. Never throws.
 */
export async function checkForUpdate(opts: UpdateCheckOptions): Promise<UpdateInfo | null> {
  if (updateCheckDisabled(opts.env)) return null;
  const now = opts.now ?? Date.now;
  const cacheFile = join(opts.cacheDir ?? companionDir(), 'update-check.json');
  const result = (c: Cache): UpdateInfo => ({
    current: opts.current,
    latest: c.latest,
    available: compareVersions(c.latest, opts.current) > 0,
    url: c.url,
    checkedAt: new Date(c.checkedAt).toISOString(),
  });

  let cached: Cache | null = null;
  try {
    cached = JSON.parse(await fsp.readFile(cacheFile, 'utf8')) as Cache;
    if (!cached.latest || typeof cached.checkedAt !== 'number') cached = null;
  } catch {
    cached = null;
  }
  if (cached && !opts.force && now() - cached.checkedAt < DAY_MS) return result(cached);

  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'rekordbox-companion-update-check' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 4000),
    });
    if (!res.ok) return cached ? result(cached) : null;
    const body = (await res.json()) as { tag_name?: string; html_url?: string; draft?: boolean; prerelease?: boolean };
    if (!body.tag_name || body.draft || body.prerelease || !parseVersion(body.tag_name)) return cached ? result(cached) : null;
    const fresh: Cache = { latest: body.tag_name.replace(/^v/, ''), url: body.html_url || RELEASES_PAGE, checkedAt: now() };
    await fsp.mkdir(opts.cacheDir ?? companionDir(), { recursive: true }).catch(() => {});
    await fsp.writeFile(cacheFile, JSON.stringify(fresh)).catch(() => {});
    return result(fresh);
  } catch {
    return cached ? result(cached) : null;
  }
}

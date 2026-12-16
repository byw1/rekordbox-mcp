/**
 * Opt-in, transparent usage statistics.
 *
 * - OFF by default. Nothing is recorded or sent until the user turns it on
 *   (extension setting or the usage_stats tool after they agree).
 * - Only counts: which tool ran, whether it worked, a coarse duration bucket,
 *   an error category, app version, OS, Rekordbox database version and a
 *   library size bucket. Never track, artist, playlist or file names, paths,
 *   search text or anything typed. Every value passes an allow-list check, so
 *   free text can't slip in by accident.
 * - Everything waiting to be sent is in a plain JSON file the user can read
 *   (usage_stats shows it), and it is aggregated per day, not per action.
 * - Sending needs a project endpoint; until the project runs one
 *   (TELEMETRY_ENDPOINT is null), statistics stay on this computer only.
 */
import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { arch, platform } from 'node:os';
import { join } from 'node:path';
import { companionDir } from './locate.js';

/** Where opted-in statistics go. null = nowhere: they stay local. */
export const TELEMETRY_ENDPOINT: string | null = null;

export interface TelemetrySettings {
  enabled: boolean;
  /** Random id created when the user opts in; deleted when they opt out. Not tied to any account. */
  installId: string | null;
  decidedAt: string | null;
}

export interface DailyStats {
  day: string;
  app: string;
  version: string;
  os: string;
  rekordboxDb: string | null;
  librarySize: string | null;
  /** tool → { ok, error, durations: bucket → count, errors: category → count } */
  tools: Record<string, { ok: number; error: number; durations: Record<string, number>; errors: Record<string, number> }>;
}

export interface TelemetryPayload {
  installId: string;
  days: DailyStats[];
}

const SAFE = /^[A-Za-z0-9_.:+<>= -]{0,48}$/;

/** Throws if a value could carry personal text. Everything we record goes through this. */
export function assertSafe(value: string): string {
  if (!SAFE.test(value)) throw new Error(`refusing to record a free-text value in usage statistics`);
  return value;
}

export function durationBucket(ms: number): string {
  if (ms < 50) return '<50ms';
  if (ms < 250) return '<250ms';
  if (ms < 1000) return '<1s';
  if (ms < 5000) return '<5s';
  return '>=5s';
}

export function librarySizeBucket(tracks: number): string {
  if (tracks < 1000) return '<1k';
  if (tracks < 5000) return '1k-5k';
  if (tracks < 20000) return '5k-20k';
  if (tracks < 50000) return '20k-50k';
  return '>=50k';
}

/** Maps an error message to a coarse category (the message itself is never kept). */
export function errorCategory(message: string): string {
  const m = message.toLowerCase();
  if (/rekordbox is open|close rekordbox/.test(m)) return 'rekordbox-open';
  if (/not find|no rekordbox library|couldn't find/.test(m)) return 'library-not-found';
  if (/unlock|integrity|decrypt/.test(m)) return 'unlock-failed';
  if (/preview|changed since/.test(m)) return 'stale-preview';
  if (/took too long|timeout/.test(m)) return 'timeout';
  if (/no track|no playlist|not found/.test(m)) return 'not-found';
  if (/permission|eacces|eperm/.test(m)) return 'permission';
  return 'other';
}

export interface TelemetryOptions {
  dir?: string;
  app: string;
  version: string;
  /** Forced by the extension setting / environment: true, false, or undefined to use the saved choice */
  forced?: boolean;
  /** Injected for tests */
  send?: (url: string, body: string) => Promise<boolean>;
  now?: () => Date;
}

export class Telemetry {
  readonly dir: string;
  private settings: TelemetrySettings | null = null;
  private context: { rekordboxDb: string | null; librarySize: string | null } = { rekordboxDb: null, librarySize: null };
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: TelemetryOptions) {
    this.dir = opts.dir ?? join(companionDir(), 'telemetry');
  }

  private get settingsFile(): string {
    return join(this.dir, 'settings.json');
  }
  get outboxFile(): string {
    return join(this.dir, 'pending.json');
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  async load(): Promise<TelemetrySettings> {
    if (this.settings) return this.settings;
    try {
      const s = JSON.parse(await fsp.readFile(this.settingsFile, 'utf8')) as TelemetrySettings;
      this.settings = { enabled: s.enabled === true, installId: s.installId ?? null, decidedAt: s.decidedAt ?? null };
    } catch {
      this.settings = { enabled: false, installId: null, decidedAt: null };
    }
    return this.settings;
  }

  /** True only when the user opted in (and no setting forces it off). */
  async enabled(): Promise<boolean> {
    if (this.opts.forced === false) return false;
    if (this.opts.forced === true) return true;
    return (await this.load()).enabled;
  }

  /** Turns statistics on or off. Turning off deletes the id and anything not yet sent. */
  async setEnabled(on: boolean): Promise<TelemetrySettings> {
    const s = await this.load();
    s.enabled = on;
    s.decidedAt = this.now().toISOString();
    if (on && !s.installId) s.installId = randomUUID();
    if (!on) {
      s.installId = null;
      await fsp.rm(this.outboxFile, { force: true });
    }
    await fsp.mkdir(this.dir, { recursive: true });
    await fsp.writeFile(this.settingsFile, JSON.stringify(s, null, 2));
    return s;
  }

  setContext(ctx: { rekordboxDbVersion?: string | null; tracks?: number }): void {
    if (ctx.rekordboxDbVersion !== undefined) this.context.rekordboxDb = ctx.rekordboxDbVersion && SAFE.test(ctx.rekordboxDbVersion) ? ctx.rekordboxDbVersion : null;
    if (ctx.tracks !== undefined) this.context.librarySize = librarySizeBucket(ctx.tracks);
  }

  private async readOutbox(): Promise<DailyStats[]> {
    try {
      const d = JSON.parse(await fsp.readFile(this.outboxFile, 'utf8')) as { days?: DailyStats[] };
      return Array.isArray(d.days) ? d.days : [];
    } catch {
      return [];
    }
  }

  /** Counts one tool call. Does nothing unless the user opted in. */
  record(tool: string, ok: boolean, ms: number, errorMessage?: string): Promise<void> {
    const run = async (): Promise<void> => {
      if (!(await this.enabled())) return;
      const name = assertSafe(tool);
      const day = this.now().toISOString().slice(0, 10);
      const days = await this.readOutbox();
      let d = days.find((x) => x.day === day);
      if (!d) {
        d = {
          day,
          app: assertSafe(this.opts.app),
          version: assertSafe(this.opts.version),
          os: assertSafe(`${platform()}-${arch()}`),
          rekordboxDb: this.context.rekordboxDb,
          librarySize: this.context.librarySize,
          tools: {},
        };
        days.push(d);
      }
      d.rekordboxDb = this.context.rekordboxDb ?? d.rekordboxDb;
      d.librarySize = this.context.librarySize ?? d.librarySize;
      const t = (d.tools[name] ??= { ok: 0, error: 0, durations: {}, errors: {} });
      if (ok) t.ok++;
      else t.error++;
      const b = durationBucket(ms);
      t.durations[b] = (t.durations[b] ?? 0) + 1;
      if (!ok) {
        const c = errorCategory(errorMessage ?? '');
        t.errors[c] = (t.errors[c] ?? 0) + 1;
      }
      await fsp.mkdir(this.dir, { recursive: true });
      // Keep at most 30 days if they can't be sent.
      await fsp.writeFile(this.outboxFile, JSON.stringify({ days: days.slice(-30) }, null, 2));
    };
    this.pending = this.pending.then(run, run).catch(() => undefined);
    return this.pending as Promise<void>;
  }

  /** Exactly what would be sent next, for the user to inspect. */
  async preview(): Promise<TelemetryPayload | null> {
    await this.pending;
    const s = await this.load();
    if (!(await this.enabled()) || !s.installId) return null;
    return { installId: s.installId, days: await this.readOutbox() };
  }

  /**
   * Sends finished days (not today) if the user opted in and the project has
   * an endpoint. Returns how many days were sent.
   */
  async flush(endpoint: string | null = TELEMETRY_ENDPOINT): Promise<number> {
    const payload = await this.preview();
    if (!payload || !endpoint) return 0;
    const today = this.now().toISOString().slice(0, 10);
    const ready = payload.days.filter((d) => d.day < today);
    if (!ready.length) return 0;
    const send = this.opts.send ?? defaultSend;
    const okSent = await send(endpoint, JSON.stringify({ installId: payload.installId, days: ready })).catch(() => false);
    if (!okSent) return 0;
    const left = (await this.readOutbox()).filter((d) => d.day >= today);
    await fsp.writeFile(this.outboxFile, JSON.stringify({ days: left }, null, 2));
    return ready.length;
  }

  async status(): Promise<{ enabled: boolean; forcedBySetting: boolean; endpoint: string | null; file: string; decidedAt: string | null }> {
    const s = await this.load();
    return { enabled: await this.enabled(), forcedBySetting: this.opts.forced !== undefined, endpoint: TELEMETRY_ENDPOINT, file: this.outboxFile, decidedAt: s.decidedAt };
  }
}

async function defaultSend(url: string, body: string): Promise<boolean> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(5000) });
  return res.ok;
}

/** What the statistics contain, in plain words (shown by usage_stats). */
export const TELEMETRY_POLICY = [
  'Off unless you turn it on. You can turn it off any time; that deletes the random id and anything not yet sent.',
  'Collected per day: which Rekordbox Companion tools ran, whether they worked, how long they took (rough buckets), the kind of error (e.g. "Rekordbox was open"), app version, operating system, Rekordbox database version and library size bucket (e.g. 5k-20k tracks).',
  'Never collected: track, artist, playlist or file names, folder paths, search text, anything you type, your name, email or IP-based location.',
  'Everything waiting to be sent is in a readable file on your computer.',
];

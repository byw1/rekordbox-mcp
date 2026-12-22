/**
 * "Send diagnostics": one redacted report a DJ can attach to a GitHub issue.
 * It explains what the app sees (versions, OS, library shape, schema, setup
 * and file checks, recent errors) without any track, playlist or file names.
 */
import { promises as fsp } from 'node:fs';
import { createHash } from 'node:crypto';
import { arch, homedir, platform, release, userInfo } from 'node:os';
import { join } from 'node:path';
import { diagnoseSetup, type SetupReport } from './diagnose.js';
import type { LibraryEditor } from './editor.js';
import type { RekordboxLibrary } from './library.js';
import { companionDir } from './locate.js';
import { checkLibraryFiles, type RepairReport } from './repair.js';
import type { Telemetry } from './telemetry.js';

// ------------------------------------------------------------------ error log

export interface LoggedError {
  at: string;
  where: string;
  message: string;
}

/** A small rolling log of recent errors, kept on disk (redacted) for diagnostics. */
export class ErrorLog {
  private items: LoggedError[] = [];
  private loaded = false;
  constructor(
    readonly file: string = join(companionDir(), 'logs', 'recent-errors.json'),
    private readonly max = 100,
  ) {}

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const d = JSON.parse(await fsp.readFile(this.file, 'utf8')) as LoggedError[];
      if (Array.isArray(d)) this.items = d.concat(this.items).slice(-this.max);
    } catch {
      // none yet
    }
  }

  async add(where: string, message: string): Promise<void> {
    await this.load();
    this.items.push({ at: new Date().toISOString(), where: redact(where), message: redact(message).slice(0, 500) });
    this.items = this.items.slice(-this.max);
    try {
      await fsp.mkdir(join(this.file, '..'), { recursive: true });
      await fsp.writeFile(this.file, JSON.stringify(this.items, null, 1));
    } catch {
      // logging must never break anything
    }
  }

  async recent(n = 20): Promise<LoggedError[]> {
    await this.load();
    return this.items.slice(-n);
  }
}

// ------------------------------------------------------------------ redaction

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let who: { home: string; user: string } | null = null;
function identity(): { home: string; user: string } {
  if (!who) {
    let user = '';
    try {
      user = userInfo().username;
    } catch {
      // some sandboxes have no user entry
    }
    who = { home: homedir(), user };
  }
  return who;
}

/**
 * Removes personal details from text: the home folder and user name, quoted
 * names (tracks, playlists), file names in paths, and email addresses.
 */
export function redact(text: string, id: { home: string; user: string } = identity()): string {
  let s = String(text);
  if (id.home && id.home.length > 1) s = s.replace(new RegExp(escapeRe(id.home), 'gi'), '~');
  if (id.user && id.user.length > 2) s = s.replace(new RegExp(`\\b${escapeRe(id.user)}\\b`, 'gi'), '<user>');
  // 64 is the longest a name before the @ may be; the limit keeps long text fast.
  s = s.replace(/[\w.+-]{1,64}@[\w-]+\.[\w.-]+/g, '<email>');
  // Quoted names: "Peak Time", 'Glue', “Glue”
  s = s.replace(/"[^"\n]{1,200}"|“[^”\n]{1,200}”|'[^'\n]{2,200}'/g, '"…"');
  // File names inside paths (keep folder structure and extension)
  s = s.replace(/([\\/])([^\\/\n"]+)\.(mp3|wav|aiff?|flac|m4a|aac|ogg|alac|mp4|xml|m3u8?)\b/gi, (_m, sep: string, _n, ext: string) => `${sep}<file>.${ext}`);
  return s;
}

// ------------------------------------------------------------------ report

export interface DiagnosticsInput {
  app: { name: string; version: string; component: string };
  library?: RekordboxLibrary | null;
  editor?: LibraryEditor | null;
  libraryPath?: string | null;
  errors?: ErrorLog;
  telemetry?: Telemetry;
  /** Where to write the report (default: <companion folder>/diagnostics) */
  outDir?: string;
}

export interface DiagnosticsReport {
  file: string;
  markdown: string;
  data: Record<string, unknown>;
}

function schemaFingerprint(lib: RekordboxLibrary) {
  const schema = lib.schema();
  const all = schema.map((t) => `${t.table}(${t.columns.join(',')})`).join(';');
  return {
    hash: createHash('sha256').update(all).digest('hex').slice(0, 16),
    tables: schema.length,
    // Table and column names come from Rekordbox, not the user: safe to share,
    // and exactly what we need to support a new Rekordbox version.
    djmd: Object.fromEntries(schema.filter((t) => /^(djmd|content|hotCue|image|setting)/.test(t.table)).map((t) => [t.table, t.columns])),
  };
}

type Redactor = (s: string) => string;

/** redact() plus named replacements for the folders we know (library, companion), longest first. */
function redactor(known: Array<[string | null | undefined, string]>): Redactor {
  const pairs = known.filter((k): k is [string, string] => !!k[0] && k[0].length > 1).sort((a, b) => b[0].length - a[0].length);
  return (text: string) => {
    let s = String(text);
    for (const [from, to] of pairs) s = s.split(from).join(to);
    return redact(s);
  };
}

function setupSection(r: SetupReport, redact: Redactor) {
  return {
    ok: r.ok,
    headline: redact(r.headline),
    problem: r.problem ? { code: r.problem.code, title: redact(r.problem.title) } : null,
    checks: r.checks.map((c) => `${c.status.toUpperCase()} ${c.label}: ${redact(c.detail)}`),
    libraryFoundBy: r.location?.source ?? null,
    libraryInDefaultPlace: r.location?.source === 'default',
  };
}

function repairSection(r: RepairReport, redact: Redactor) {
  return {
    ok: r.ok,
    checks: r.checks.map((c) => `${c.status.toUpperCase()} ${c.label}: ${redact(c.detail)}`),
    backups: r.backups.length,
  };
}

/** Builds the report and saves it as a Markdown file. Reads only; never changes the library. */
export async function createDiagnosticsReport(input: DiagnosticsInput): Promise<DiagnosticsReport> {
  const lib = input.library ?? null;
  const loc = lib?.location ?? input.editor?.location ?? null;
  const redact = redactor([
    [loc?.dbPath, '<library folder>/master.db'],
    [loc?.dataDir, '<library folder>'],
    [input.editor?.dir, '<companion folder>'],
    [companionDir(), '<companion folder>'],
    [input.libraryPath, '<library folder>'],
  ]);
  const data: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    app: input.app,
    system: { os: platform(), release: release(), arch: arch(), node: process.versions.node },
  };
  try {
    data.setup = setupSection(await diagnoseSetup({ path: input.libraryPath, library: lib }), redact);
  } catch (e) {
    data.setup = { error: redact((e as Error).message) };
  }
  if (lib) {
    const { dbPath, loadedAt, topGenres, ...stats } = lib.stats();
    void dbPath; void loadedAt;
    data.library = { ...stats, topGenres: topGenres.length, sources: { streaming: lib.allTracks().filter((t) => t.source === 'streaming').length, samples: lib.allTracks().filter((t) => t.isSample).length } };
    await lib.ready();
    data.schema = schemaFingerprint(lib);
  }
  if (input.editor) {
    try {
      data.files = repairSection(await checkLibraryFiles(input.editor), redact);
      const history = await input.editor.history();
      data.edits = { total: history.length, undone: history.filter((h) => h.undoneAt).length, last: history.slice(-5).map((h) => ({ at: h.appliedAt, changes: h.changes.length, undone: !!h.undoneAt })) };
    } catch (e) {
      data.files = { error: redact((e as Error).message) };
    }
  }
  data.recentErrors = input.errors ? (await input.errors.recent(20)).map((e) => ({ ...e, message: redact(e.message) })) : [];
  data.usageStats = input.telemetry ? { enabled: (await input.telemetry.status()).enabled } : null;

  const json = JSON.stringify(data, null, 2);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = input.outDir ?? join(companionDir(), 'diagnostics');
  const file = join(outDir, `rekordbox-companion-diagnostics-${stamp}.md`);
  const setup = data.setup as { headline?: string } | undefined;
  const markdown = [
    `# Rekordbox Companion diagnostics`,
    '',
    `- App: ${input.app.name} ${input.app.version} (${input.app.component})`,
    `- System: ${platform()} ${release()} ${arch()}, Node ${process.versions.node}`,
    `- Setup: ${setup?.headline ?? 'unknown'}`,
    lib ? `- Library: ${lib.size} tracks, Rekordbox database version ${lib.stats().rekordboxDbVersion ?? 'unknown'}` : '- Library: not loaded',
    '',
    'No track, artist, playlist or file names are included. Home folder and user name are replaced with ~ and <user>.',
    '',
    '```json',
    json,
    '```',
    '',
  ].join('\n');
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.writeFile(file, markdown);
  return { file, markdown, data };
}

/** A pre-filled "new issue" link. Carries only versions, never report content. */
export function newIssueUrl(repo: string, app: { version: string; component: string }): string {
  const title = `Bug: `;
  const body = `**What happened?**\n\n\n**What did you expect?**\n\n\n**Diagnostics**\nPlease drag the diagnostics report file here.\n\n_${app.component} ${app.version} on ${platform()} ${arch()}_`;
  return `https://github.com/${repo}/issues/new?labels=bug&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

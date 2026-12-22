#!/usr/bin/env node
/**
 * Verifies Rekordbox Companion against a real Rekordbox library, safely.
 *
 *   node scripts/verify-library.mjs <library folder or master.db> --rekordbox 7.3.0 [--out report-dir] [--no-write-test]
 *
 * It never touches the library you point it at. It copies master.db (plus
 * master.db-wal/-shm and masterPlaylists6.xml if present) to a temp folder
 * and works only on the copy:
 *
 *   1. opens the copy with the core reader (decrypt, WAL replay, schema)
 *   2. starts the built Claude extension server on the copy and calls every
 *      read-only tool, timing each one
 *   3. write round trip on the copy: preview → apply → reopen and check →
 *      undo → check the library reads back exactly as before
 *   4. compares the schema with the Rekordbox 6 schema the fixtures use, so
 *      new 7.x tables and columns show up
 *
 * The report has counts, timings, schema names and pass/fail only: no track
 * titles, artists, playlist names or file paths. It is written to
 * <out>/report.json and <out>/report.md and can be committed to
 * docs/data/verified/ to update the compatibility page.
 *
 * Needs `npm run build` first.
 */
import { copyFileSync, existsSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    rekordbox: { type: 'string' },
    os: { type: 'string' },
    out: { type: 'string' },
    'no-write-test': { type: 'boolean' },
    label: { type: 'string' },
  },
});
if (!positionals[0]) {
  console.error('usage: verify-library.mjs <library folder or master.db> --rekordbox <version> [--out dir] [--no-write-test]');
  process.exit(2);
}
const input = resolve(positionals[0]);
const srcDb = statSync(input).isDirectory() ? join(input, 'master.db') : input;
const srcDir = dirname(srcDb);
if (!existsSync(srcDb)) throw new Error(`no master.db at ${srcDb}`);

const core = await import(pathToFileURL(join(ROOT, 'packages/core/dist/index.js')).href);
const { RekordboxLibrary, LibraryEditor } = core;

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const checks = [];
const timings = {};
async function check(name, fn) {
  const t = performance.now();
  try {
    const detail = await fn();
    checks.push({ name, ok: true, ms: Math.round(performance.now() - t), detail: detail ?? '' });
    console.log(`  ok  ${name}${detail ? ` - ${detail}` : ''}`);
  } catch (e) {
    checks.push({ name, ok: false, ms: Math.round(performance.now() - t), detail: String(e?.message ?? e).replace(/\/[^\s'"]+/g, '<path>').slice(0, 300) });
    console.log(`FAIL  ${name} - ${e?.message ?? e}`);
  }
}
const assert = (c, m) => {
  if (!c) throw new Error(m);
};

// ------------------------------------------------------------ 0. private copy
const work = mkdtempSync(join(tmpdir(), 'rbc-verify-'));
const originalHashes = {};
for (const f of ['master.db', 'master.db-wal', 'master.db-shm', 'masterPlaylists6.xml']) {
  const p = join(srcDir, f);
  if (existsSync(p)) {
    originalHashes[f] = sha(p);
    copyFileSync(p, join(work, f));
  }
}
// Analysis files are only read, so link to them instead of copying gigabytes.
if (existsSync(join(srcDir, 'share'))) {
  try {
    symlinkSync(join(srcDir, 'share'), join(work, 'share'), 'junction');
  } catch {
    /* no ANLZ checks then */
  }
}
const db = join(work, 'master.db');
const sizes = Object.fromEntries(Object.keys(originalHashes).map((f) => [f, statSync(join(work, f)).size]));

// ------------------------------------------------------------ 1. core reader
let lib;
let stats;
await check('decrypts and opens the copy', async () => {
  const t = performance.now();
  lib = await RekordboxLibrary.openFile(db, work);
  timings.open = Math.round(performance.now() - t);
  stats = lib.stats();
  return `${stats.tracks} tracks in ${timings.open} ms`;
});
if (!lib) finish();

await check('WAL changes are read', () => {
  if (!existsSync(join(work, 'master.db-wal'))) return 'no master.db-wal (Rekordbox was closed)';
  return stats.includesUncheckpointedChanges ? 'uncheckpointed changes included' : 'WAL present, already checkpointed';
});
await check('every track has the basics', () => {
  const tracks = lib.allTracks();
  const noTitle = tracks.filter((t) => !t.title).length;
  const badBpm = tracks.filter((t) => t.bpm && (t.bpm < 40 || t.bpm > 300)).length;
  assert(tracks.length === stats.tracks, 'track count mismatch');
  return `${noTitle} without title, ${badBpm} with BPM outside 40–300, ${stats.withoutKey} without key, ${stats.unanalysed} unanalysed`;
});
await check('playlists, smart playlists and folders resolve', () => {
  let n = 0;
  for (const p of lib.playlistList()) n += lib.playlistTracks(p.id).length;
  return `${stats.playlists} playlists (${stats.smartPlaylists} smart), ${n} entries`;
});
await check('history sessions resolve', () => {
  let n = 0;
  for (const h of lib.histories()) n += lib.historyTracks(h.id).length;
  return `${stats.historySessions} sessions, ${n} plays`;
});
await check('hot cues and memory cues read', () => {
  let cues = 0;
  for (const t of lib.allTracks()) cues += lib.cues(t.id).length;
  return `${cues} cues`;
});
await check('analysis files (beat grid, phrases) parse for a sample', async () => {
  const sample = lib.allTracks().filter((t) => t.analysed).slice(0, 25);
  let found = 0;
  let parsed = 0;
  for (const t of sample) {
    const a = await lib.analysis(t.id).catch(() => null);
    if (a) {
      found++;
      if (a.beats?.length || a.phrases?.length || a.waveform?.length) parsed++;
    }
  }
  if (!found) return 'no ANLZ files next to this master.db (copy share/PIONEER too to test them)';
  assert(parsed > 0, `found ${found} analysis files, none parsed`);
  return `${parsed}/${sample.length} parsed`;
});
await check('search is fast', () => {
  const t = performance.now();
  for (const q of ['a', 'the', 'remix', 'mix', 'house']) lib.search({ text: q, limit: 50 });
  timings.search5 = Math.round(performance.now() - t);
  return `5 searches in ${timings.search5} ms`;
});

// Schema: names only (no data)
const schema = lib.schema();
const refLib = await RekordboxLibrary.openFile(join(ROOT, 'packages/core/test/fixtures/golden/rb6/master.db')).catch(() => null);
const ref = new Map((refLib?.schema() ?? []).map((t) => [t.table, new Set(t.columns)]));
const newTables = schema.filter((t) => !ref.has(t.table)).map((t) => t.table);
const newColumns = schema.filter((t) => ref.has(t.table)).flatMap((t) => t.columns.filter((c) => !ref.get(t.table).has(c)).map((c) => `${t.table}.${c}`));
const missingTables = [...ref.keys()].filter((t) => !schema.some((s) => s.table === t));
refLib?.close();

// ------------------------------------------------------------ 2. the Claude extension on the copy
const server = join(ROOT, 'packages/mcp/dist/bundle/server/index.mjs');
const toolTimings = {};
if (existsSync(server)) {
  const r = createRequire(join(ROOT, 'packages/mcp/package.json'));
  const { Client } = await import(pathToFileURL(r.resolve('@modelcontextprotocol/client')).href);
  const { StdioClientTransport } = await import(pathToFileURL(r.resolve('@modelcontextprotocol/client/stdio')).href);
  const home = mkdtempSync(join(tmpdir(), 'rbc-verify-home-'));
  const client = new Client({ name: 'verify-library', version: '1.0.0' });
  const t0 = performance.now();
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env, RBC_LIBRARY_PATH: work, HOME: home, USERPROFILE: home, APPDATA: home, RBC_NO_UPDATE_CHECK: '1' } }));
  timings.serverStart = Math.round(performance.now() - t0);
  const first = lib.allTracks().find((t) => t.analysed) ?? lib.allTracks()[0];
  const ids = lib.allTracks().slice(0, 8).map((t) => t.id);
  const pl = [...lib.playlistList()].filter((p) => p.kind !== 'folder' && p.trackCount > 0).sort((a, b) => (a.kind === 'playlist' ? -1 : 0) - (b.kind === 'playlist' ? -1 : 0))[0];
  const calls = {
    check_setup: {},
    library_overview: {},
    search_tracks: { text: 'mix', limit: 20 },
    get_track: { track: first?.id },
    list_playlists: {},
    get_playlist: pl ? { playlist: pl.id } : null,
    play_history: { session: 'last' },
    suggest_next_tracks: { track: first?.id, limit: 10 },
    build_set: { durationMin: 60, save: false },
    plan_transitions: { trackIds: ids.slice(0, 4) },
    gig_insights: {},
    smart_crates: {},
    library_health: { checkFiles: false },
    health_score: { checkFiles: false },
    dj_wrapped: {},
    share_set: { trackIds: ids.slice(0, 4) },
    gig_prep: { trackIds: ids.slice(0, 4) },
    query_library: { sql: 'SELECT COUNT(*) AS n FROM djmdContent' },
    export_rekordbox_xml: pl ? { playlists: [pl.id] } : null,
    create_diagnostics_report: {},
    repair_library: { action: 'check' },
  };
  for (const [name, args] of Object.entries(calls)) {
    if (!args) continue;
    await check(`Claude tool ${name}`, async () => {
      const t = performance.now();
      const res = await client.callTool({ name, arguments: args });
      toolTimings[name] = Math.round(performance.now() - t);
      assert(!res.isError, (res.content?.[0]?.text ?? '').slice(0, 200));
      return `${toolTimings[name]} ms`;
    });
  }
  await client.close();
  rmSync(home, { recursive: true, force: true });
} else {
  checks.push({ name: 'Claude tools', ok: false, detail: 'server not built: run npm run build' });
}

// ------------------------------------------------------------ 3. write round trip on the copy
if (!values['no-write-test']) {
  const editor = new LibraryEditor({ dbPath: db, dataDir: work, source: 'override' }, { dir: join(work, 'companion'), isRunning: async () => false });
  const ids = lib.allTracks().slice(0, 3).map((t) => t.id);
  const target = lib.allTracks()[0];
  const before = { tracks: stats.tracks, playlists: stats.playlists, rating: target?.rating };
  const name = `RBC verify ${Date.now()}`;
  let record;
  await check('write: preview changes nothing on disk', async () => {
    const h = sha(db);
    const plan = await editor.preview([
      { op: 'createPlaylist', name, trackIds: ids },
      { op: 'setRating', trackIds: [target.id], rating: target.rating === 5 ? 4 : 5 },
    ]);
    assert(sha(db) === h, 'preview modified master.db');
    record = plan;
    return plan.summary;
  });
  await check('write: apply, then the library reads the change', async () => {
    const t = performance.now();
    record = await editor.apply(record.id);
    timings.apply = Math.round(performance.now() - t);
    const after = await RekordboxLibrary.openFile(db, work);
    const p = after.playlistList().find((x) => x.name === name);
    assert(p, 'new playlist not found after reopen');
    assert(after.playlistTracks(p.id).length === ids.length, 'playlist has the wrong tracks');
    assert(after.track(target.id).rating !== before.rating, 'rating not written');
    assert(after.stats().tracks === before.tracks, 'track count changed');
    after.close();
    return `${timings.apply} ms incl. verified backup`;
  });
  await check('write: undo restores the library exactly', async () => {
    await editor.undo({ id: record.id });
    const after = await RekordboxLibrary.openFile(db, work);
    assert(!after.playlistList().some((x) => x.name === name), 'playlist still there after undo');
    assert(after.track(target.id).rating === before.rating, 'rating not restored');
    assert(after.stats().playlists === before.playlists, 'playlist count differs after undo');
    after.close();
  });
}
lib.close();
finish();

function finish() {
  // The original must be untouched.
  for (const [f, h] of Object.entries(originalHashes)) {
    if (existsSync(join(srcDir, f)) && sha(join(srcDir, f)) !== h) checks.push({ name: `original ${f} untouched`, ok: false, detail: 'CHANGED (Rekordbox may have been running)' });
  }
  try {
    rmSync(join(work, 'share'), { force: true }); // the link only, never what it points to
  } catch {
    /* rm below doesn't follow links either */
  }
  rmSync(work, { recursive: true, force: true });
  const report = {
    label: values.label ?? null,
    rekordbox: values.rekordbox ?? null,
    os: values.os ?? process.platform,
    companion: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version,
    commit: process.env.GITHUB_SHA ?? null,
    at: new Date().toISOString().slice(0, 10),
    library: stats
      ? { tracks: stats.tracks, playlists: stats.playlists, smartPlaylists: stats.smartPlaylists, historySessions: stats.historySessions, myTags: stats.myTags, dbVersion: stats.rekordboxDbVersion, hadWal: 'master.db-wal' in originalHashes, sizeMB: Math.round((sizes['master.db'] ?? 0) / 1e5) / 10 }
      : null,
    timings: { ...timings, tools: toolTimings },
    schema: { tables: schema?.length ?? 0, newTables: newTables ?? [], newColumns: newColumns ?? [], missingTables: missingTables ?? [] },
    passed: checks.filter((c) => c.ok).length,
    failed: checks.filter((c) => !c.ok).length,
    checks,
  };
  const out = resolve(values.out ?? join(ROOT, 'out', 'verify'));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(out, 'report.md'), markdown(report));
  console.log(`\n${report.passed} passed, ${report.failed} failed → ${join(out, 'report.md')}`);
  process.exit(report.failed ? 1 : 0);
}

function markdown(r) {
  const lines = [`# Library verification: Rekordbox ${r.rekordbox ?? '?'} on ${r.os}`, '', `Companion ${r.companion}, ${r.at}. ${r.passed} passed, ${r.failed} failed.`, ''];
  if (r.library) lines.push(`Library: ${r.library.tracks} tracks, ${r.library.playlists} playlists (${r.library.smartPlaylists} smart), ${r.library.historySessions} history sessions, ${r.library.sizeMB} MB, DB version ${r.library.dbVersion ?? '?'}${r.library.hadWal ? ', with uncheckpointed WAL' : ''}.`, '');
  lines.push('| Check | Result | Time |', '|---|---|---|');
  for (const c of r.checks) lines.push(`| ${c.name} | ${c.ok ? '✅' : '❌'} ${String(c.detail).replace(/\|/g, '\\|')} | ${c.ms ?? ''} ms |`);
  lines.push('', '## Schema compared with Rekordbox 6', '', `- ${r.schema.tables} tables`, `- New tables: ${r.schema.newTables.join(', ') || 'none'}`, `- New columns: ${r.schema.newColumns.join(', ') || 'none'}`, `- Missing tables: ${r.schema.missingTables.join(', ') || 'none'}`, '');
  return lines.join('\n');
}

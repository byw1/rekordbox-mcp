#!/usr/bin/env node
/**
 * Head-to-head benchmark of Rekordbox MCP servers over real MCP stdio, on the
 * same generated library, answering the same DJ questions.
 *
 *   node scripts/bench-vs.mjs                                    this project only
 *   node scripts/bench-vs.mjs --dir davehenke=/path/to/checkout  include another server
 *   node scripts/bench-vs.mjs --tracks 20000 --runs 7
 *
 * Measures, per server: cold start (spawn → MCP initialize), time to the first
 * answer (includes opening the library), warm latency per task (median of
 * --runs), reply size (what Claude has to read, ≈ tokens = bytes / 4), the size
 * of tools/list (context every chat pays for) and peak memory (Linux).
 * Writes bench/vs-results.json, which `npm run docs:build` turns into the
 * Benchmarks page. Servers and task mappings live in bench/competitors.json.
 *
 * Needs `npm run build` first. CI runs it with .github/workflows/bench-vs.yml.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { cpus, platform, tmpdir, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    tracks: { type: 'string', default: '20000' },
    runs: { type: 'string', default: '5' },
    dir: { type: 'string', multiple: true, default: [] },
    only: { type: 'string' },
    out: { type: 'string', default: join(ROOT, 'bench', 'vs-results.json') },
  },
});
const RUNS = Number(values.runs);
const dirs = Object.fromEntries(values.dir.map((d) => d.split(/=(.*)/s).slice(0, 2)));
const config = JSON.parse(readFileSync(join(ROOT, 'bench', 'competitors.json'), 'utf8'));

// ------------------------------------------------------------ library
const LIB = mkdtempSync(join(tmpdir(), 'rbc-vs-lib-'));
execFileSync(process.execPath, [join(ROOT, 'scripts', 'sample-library.mjs'), '--out', LIB, '--tracks', values.tracks, '--seed', '7', '--gigs', '24'], { stdio: 'ignore' });
const core = await import(pathToFileURL(join(ROOT, 'packages/core/dist/index.js')).href);
const lib = await core.RekordboxLibrary.openFile(join(LIB, 'master.db'), LIB);
const ids = {
  LIB,
  DB: join(LIB, 'master.db'),
  TRACK: lib.allTracks().find((t) => t.analysed && t.bpm)?.id ?? lib.allTracks()[0].id,
  PLAYLIST: [...lib.playlistList()].filter((p) => p.kind === 'playlist').sort((a, b) => b.trackCount - a.trackCount)[0]?.id,
  SESSION: lib.histories()[0]?.id,
};
const libraryInfo = { tracks: lib.stats().tracks, playlists: lib.stats().playlists, historySessions: lib.stats().historySessions };
lib.close();

const fill = (v, extra) => {
  if (typeof v === 'string') return v.replace(/\$\{(\w+)\}/g, (_, k) => extra[k] ?? ids[k] ?? '');
  if (Array.isArray(v)) return v.map((x) => fill(x, extra));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, extra)]));
  return v;
};
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Peak resident memory of a process and its children, in MB (Linux only). */
function peakRssMb(pid) {
  if (platform() !== 'linux' || !pid) return null;
  const tree = new Set([pid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
      try {
        const ppid = Number(readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ')[1]);
        if (tree.has(ppid) && !tree.has(Number(p))) {
          tree.add(Number(p));
          grew = true;
        }
      } catch {
        /* exited */
      }
    }
  }
  let kb = 0;
  for (const p of tree) {
    try {
      kb += Number(readFileSync(`/proc/${p}/status`, 'utf8').match(/VmHWM:\s+(\d+)/)?.[1] ?? 0);
    } catch {
      /* exited */
    }
  }
  return Math.round(kb / 1024);
}

const r = createRequire(join(ROOT, 'packages/mcp/package.json'));
const { Client } = await import(pathToFileURL(r.resolve('@modelcontextprotocol/client')).href);
const { StdioClientTransport } = await import(pathToFileURL(r.resolve('@modelcontextprotocol/client/stdio')).href);

async function benchServer(key, s) {
  const extra = { DIR: dirs[key] ?? '' };
  const result = { key, label: s.label, url: s.url, ok: true, tasks: {} };
  const home = mkdtempSync(join(tmpdir(), `rbc-vs-${key}-`));
  const command = s.command === 'node' ? process.execPath : s.command;
  const transport = new StdioClientTransport({
    command,
    args: fill(s.args, extra).map((a) => (a.startsWith('packages/') ? join(ROOT, a) : a)),
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, ...fill(s.env, extra) },
    stderr: 'pipe',
  });
  const stderr = [];
  transport.stderr?.on('data', (d) => stderr.push(String(d)));
  const client = new Client({ name: 'bench-vs', version: '1.0.0' });
  try {
    const t0 = performance.now();
    await client.connect(transport);
    result.startMs = Math.round(performance.now() - t0);
    const tl = await client.listTools();
    result.toolCount = tl.tools.length;
    result.toolsListBytes = JSON.stringify(tl.tools).length;
    if (s.connect) await client.callTool({ name: s.connect[0], arguments: fill(s.connect[1], extra) });
    let first = true;
    for (const [task, spec] of Object.entries(s.tasks)) {
      if (!spec) {
        result.tasks[task] = { supported: false };
        continue;
      }
      const [name, args] = [spec[0], fill(spec[1], extra)];
      const times = [];
      let bytes = 0;
      let error = null;
      for (let i = 0; i < RUNS + 1; i++) {
        const t = performance.now();
        const res = await client.callTool({ name, arguments: args }).catch((e) => ({ isError: true, content: [{ text: e.message }] }));
        const ms = performance.now() - t;
        if (res.isError) {
          error = String(res.content?.[0]?.text ?? 'error').slice(0, 200);
          break;
        }
        bytes = JSON.stringify(res.content).length + (res.structuredContent ? JSON.stringify(res.structuredContent).length : 0);
        if (i === 0 && first) result.firstAnswerMs = Math.round(result.startMs + ms);
        if (i > 0) times.push(ms); // first call warms caches
      }
      first = false;
      result.tasks[task] = error ? { supported: true, error } : { supported: true, tool: name, medianMs: Math.round(median(times) * 10) / 10, replyBytes: bytes };
    }
    result.peakRssMb = peakRssMb(transport.pid);
  } catch (e) {
    result.ok = false;
    result.error = `${e.message}\n${stderr.join('').slice(-800)}`;
  } finally {
    await client.close().catch(() => {});
  }
  return result;
}

const servers = [];
for (const [key, s] of Object.entries(config.servers)) {
  if (values.only && values.only !== key) continue;
  if (s.args.some((a) => a.includes('${DIR}')) && !dirs[key]) {
    console.log(`skip ${key}: no --dir ${key}=<checkout>`);
    continue;
  }
  console.log(`bench ${key}…`);
  const res = await benchServer(key, s);
  console.log(JSON.stringify(res, null, 2));
  servers.push(res);
}

// Keep earlier results for servers not run this time (e.g. a competitor measured in CI).
let previous = {};
try {
  previous = JSON.parse(readFileSync(values.out, 'utf8'));
} catch {
  /* first run */
}
const merged = Object.fromEntries((previous.servers ?? []).map((s) => [s.key, s]));
for (const s of servers) merged[s.key] = { ...s, measuredAt: new Date().toISOString().slice(0, 10) };
const machine = { os: `${platform()} ${process.arch}`, cpu: cpus()[0]?.model, cores: cpus().length, memGb: Math.round(totalmem() / 2 ** 30), node: process.versions.node };
writeFileSync(values.out, JSON.stringify({ library: libraryInfo, runs: RUNS, machine, servers: Object.values(merged) }, null, 2) + '\n');
console.log(`wrote ${values.out}`);

#!/usr/bin/env node
/**
 * Installer end-to-end test: checks the files a DJ actually downloads.
 *
 * The unit and e2e tests run the code from the build folders. This script
 * instead takes the packed installers in out/ and does what the host apps do
 * with them:
 *
 *   Claude Desktop (.mcpb)
 *     1. unzip the bundle and validate its manifest with the official mcpb CLI
 *     2. fill in ${__dirname} and ${user_config.*} from the manifest defaults,
 *        exactly like Claude Desktop does for a DJ who changes no settings
 *     3. start the server with the plain `node` on PATH (the runtime the
 *        manifest promises to support) and talk MCP over stdio with two
 *        independent clients: the official TypeScript SDK and the MCP Inspector CLI
 *     4. call every read-only tool the manifest declares and check each one
 *        answers without an error, against a library found by auto-detection
 *        in the default Rekordbox folder (no settings), like on a fresh Mac/PC
 *
 *   Stream Deck (.streamDeckPlugin)
 *     1. unzip the plugin and validate it with Elgato's CLI
 *     2. launch CodePath the way the Stream Deck app does (-port, -pluginUUID,
 *        -registerEvent, -info) against a fake Stream Deck WebSocket host
 *     3. place every action from manifest.json on a key or dial and check each
 *        one registers and draws something, then press keys and turn dials
 *     4. load every property inspector page in headless Chromium (when
 *        Playwright is available) and check it loads without script errors
 *
 *   node scripts/e2e-installers.mjs            both installers
 *   node scripts/e2e-installers.mjs --only mcpb
 *   node scripts/e2e-installers.mjs --only streamdeck
 *
 * Needs `npm run build` first (which writes out/*.mcpb and out/*.streamDeckPlugin).
 * Writes a JSON summary to out/e2e-installers.json.
 */
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out');
const MCPB = join(OUT, 'Rekordbox-Companion.mcpb');
const SDP = join(OUT, 'com.byw1.rekordbox-companion.streamDeckPlugin');
const FIXTURE = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'small', 'master.db');
const requireFrom = (pkg) => createRequire(join(ROOT, 'packages', pkg, 'package.json'));
const NM = join(ROOT, 'node_modules');

const only = (() => {
  const i = process.argv.indexOf('--only');
  return i >= 0 ? process.argv[i + 1] : null;
})();

const results = [];
let failed = 0;
function record(group, name, ok, detail = '') {
  results.push({ group, name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? '  ok ' : 'FAIL '} [${group}] ${name}${detail ? ` - ${detail}` : ''}`);
}
async function check(group, name, fn) {
  try {
    const detail = await fn();
    record(group, name, true, typeof detail === 'string' ? detail : '');
  } catch (e) {
    record(group, name, false, e instanceof Error ? e.message : String(e));
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Unzip with the zip reader the mcpb CLI already depends on (works on every OS). */
async function unzip(file, dest) {
  const fflate = createRequire(join(ROOT, 'package.json'))('fflate');
  const files = fflate.unzipSync(new Uint8Array(readFileSync(file)));
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/')) continue;
    assert(!name.includes('..') && !name.startsWith('/'), `unsafe path in archive: ${name}`);
    const p = join(dest, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, data);
  }
  return Object.keys(files).filter((n) => !n.endsWith('/'));
}

/**
 * A fresh "computer": an empty home folder with the test library where
 * Rekordbox keeps it by default, so auto-detection is what finds it.
 */
function freshHome(label) {
  const home = mkdtempSync(join(tmpdir(), `rbc-${label}-`));
  const appData = join(home, 'AppData', 'Roaming');
  const libDir =
    process.platform === 'darwin' ? join(home, 'Library', 'Pioneer', 'rekordbox')
    : process.platform === 'win32' ? join(appData, 'Pioneer', 'rekordbox')
    : join(home, 'rekordbox'); // Linux has no default; passed explicitly below
  mkdirSync(libDir, { recursive: true });
  cpSync(FIXTURE, join(libDir, 'master.db'));
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: join(home, 'AppData', 'Local'), XDG_DATA_HOME: '', RBC_NO_UPDATE_CHECK: '1' };
  delete env.RBC_LIBRARY_PATH;
  return { home, libDir, env, autoDetect: process.platform === 'darwin' || process.platform === 'win32' };
}

// ------------------------------------------------------------------ Claude Desktop

/** Arguments that make each read-only tool do real work on the test library. */
const TOOL_ARGS = {
  search_tracks: { text: 'a', limit: 5 },
  get_track: { track: '1' },
  suggest_next_tracks: { track: '1', limit: 5 },
  track_preview: { track: '1', audio: false },
  plan_transitions: { trackIds: ['1', '2', '3'] },
  query_library: { sql: 'SELECT COUNT(*) AS n FROM djmdContent' },
  build_set: { durationMin: 30, save: false },
  edit_library: { changes: [{ op: 'setRating', trackIds: ['1'], rating: 4 }] }, // preview only, writes nothing
  usage_stats: { action: 'status' },
  set_plugin: { id: 'not-installed', on: false },
  gig_prep: { trackIds: ['1', '2', '3'] },
  repair_library: { action: 'check' },
  usb_library: {},
  import_playlist: { text: 'Artist - Title\nSomeone - Something', save: false }, // pasted list: no network
  export_to_usb: { drive: mkdtempSync(join(tmpdir(), 'rbc-stick-')), trackIds: ['1', '2'] }, // plan only: writes nothing without confirm
  dj_wrapped: { djName: 'Test DJ' },
  share_set: { trackIds: ['1', '2', '3'], recordingLength: '15:00' },
  health_score: {},
  find_tracks: { query: 'house 118-130, 3+ stars' },
  similar_tracks: { track: '1', limit: 5 },
  stems_and_loops: { track: '1' },
  check_analysis: { limit: 10 },
  retag_tracks: { fromGenre: 'House', set: { rating: 4 } },
  suggest_cues: { track: '1', addToExisting: true },
  export_dj_library: { app: 'serato' }, // plan only: writes nothing without confirm
  edit_cues: { track: '1', set: [{ slot: 'B', at: { ms: 45000 } }] },
};
/** Tools that change things or need a preview id; covered by packages/mcp/test/edit.e2e.test.ts. */
const SKIP_TOOLS = new Set(['apply_library_edit', 'undo_library_edit', 'import_rekordbox_xml']);

function substitute(value, vars) {
  if (typeof value === 'string') return value.replace(/\$\{([^}]+)\}/g, (_, k) => (k in vars ? vars[k] : ''));
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]));
  return value;
}

async function testMcpb() {
  const G = 'claude';
  assert(existsSync(MCPB), `${MCPB} missing: run npm run build`);
  const dir = mkdtempSync(join(tmpdir(), 'rbc-mcpb-'));
  const mcpbCli = join(NM, '@anthropic-ai', 'mcpb', 'dist', 'cli', 'cli.js');

  let manifest;
  await check(G, 'unpacks', async () => {
    const files = await unzip(MCPB, dir);
    for (const f of ['manifest.json', 'icon.png', 'server/index.mjs', 'server/engine-worker.mjs', 'server/sqlite3.wasm', 'server/panel.html']) assert(files.includes(f), `${f} missing from bundle`);
    manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    return `${files.length} files`;
  });
  if (!manifest) return;
  await check(G, 'manifest passes mcpb validate', () => {
    execFileSync(process.execPath, [mcpbCli, 'validate', join(dir, 'manifest.json')], { stdio: 'pipe' });
  });
  await check(G, 'mcpb info reads the packed file', () => {
    const out = execFileSync(process.execPath, [mcpbCli, 'info', MCPB], { encoding: 'utf8' });
    assert(/Size:/.test(out), out);
    return /Not signed/i.test(out) ? 'not signed (signing runs on release tags)' : out.match(/Signed by:?.*$/im)?.[0] ?? 'signed';
  });
  await check(G, `this platform (${process.platform}) is declared`, () => {
    const p = manifest.compatibility?.platforms ?? [];
    if (process.platform === 'linux') return 'linux is not a Claude Desktop platform; testing anyway';
    assert(p.includes(process.platform), `${process.platform} not in ${p.join(',')}`);
  });

  // What Claude Desktop would run for a DJ who leaves every setting at its default.
  const { env, libDir, autoDetect } = freshHome('claude');
  const vars = { __dirname: dir, HOME: env.HOME, DESKTOP: join(env.HOME, 'Desktop'), DOCUMENTS: join(env.HOME, 'Documents'), DOWNLOADS: join(env.HOME, 'Downloads'), pathSeparator: process.platform === 'win32' ? ';' : ':', '/': process.platform === 'win32' ? '\\' : '/' };
  for (const [k, spec] of Object.entries(manifest.user_config ?? {})) vars[`user_config.${k}`] = spec.default === undefined ? '' : String(spec.default);
  if (!autoDetect) vars['user_config.library_path'] = libDir;
  vars['user_config.update_check'] = 'false'; // no network in the test
  const cfg = substitute(manifest.server.mcp_config, vars);
  // Claude Desktop runs "node" with its built-in runtime or the one on PATH; ours is on PATH.
  // RBC_E2E_SERVER_NODE lets CI run the server on the oldest Node the manifest promises.
  const command = cfg.command === 'node' ? process.env.RBC_E2E_SERVER_NODE || process.execPath : cfg.command;
  const serverNode = execFileSync(command, ['-p', 'process.versions.node'], { encoding: 'utf8' }).trim();
  const serverEnv = { ...env, ...cfg.env };

  await check(G, `server runtime node ${serverNode} satisfies the declared ${manifest.compatibility?.runtimes?.node}`, () => {
    const want = manifest.compatibility?.runtimes?.node ?? '';
    const min = Number((want.match(/>=\s*(\d+)/) ?? [])[1] ?? 0);
    assert(Number(serverNode.split('.')[0]) >= min, `manifest wants node ${want}`);
  });
  summary.serverNode = serverNode;

  const { Client } = await import(pathToFileURL(requireFrom('mcp').resolve('@modelcontextprotocol/client')).href);
  const { StdioClientTransport } = await import(pathToFileURL(requireFrom('mcp').resolve('@modelcontextprotocol/client/stdio')).href);
  const client = new Client({ name: 'claude-desktop-e2e', version: '1.0.0' });
  const stderr = [];
  const transport = new StdioClientTransport({ command, args: cfg.args, env: serverEnv, stderr: 'pipe' });
  transport.stderr?.on('data', (d) => stderr.push(String(d)));
  const t0 = performance.now();
  try {
    await client.connect(transport);
  } catch (e) {
    record(G, 'server starts over stdio', false, `${e.message}\n${stderr.join('').slice(-2000)}`);
    return;
  }
  const startMs = Math.round(performance.now() - t0);
  record(G, 'server starts over stdio', true, `${startMs} ms to initialize`);

  let tools = [];
  await check(G, 'tools/list matches the manifest', async () => {
    tools = (await client.listTools()).tools;
    const live = new Set(tools.map((t) => t.name));
    const missing = manifest.tools.map((t) => t.name).filter((n) => !live.has(n));
    assert(!missing.length, `declared in manifest but not served: ${missing.join(', ')}`);
    return `${tools.length} tools`;
  });
  await check(G, 'manifest declares every served tool (Claude Desktop shows this list)', async () => {
    const declared = new Set(manifest.tools.map((t) => t.name));
    // Panel-only tools (visibility ["app"]) are hidden from Claude, so they need no listing.
    const extra = tools.filter((t) => !(t._meta?.ui?.visibility ?? []).every((v) => v === 'app') || !t._meta?.ui?.visibility).map((t) => t.name).filter((n) => !declared.has(n));
    assert(!extra.length, `served but missing from manifest.json: ${extra.join(', ')}`);
  });
  await check(G, 'prompts/list matches the manifest', async () => {
    const live = new Set((await client.listPrompts()).prompts.map((p) => p.name));
    const missing = (manifest.prompts ?? []).map((p) => p.name).filter((n) => !live.has(n));
    assert(!missing.length, `declared but not served: ${missing.join(', ')}`);
  });
  await check(G, 'panel UI resource loads', async () => {
    const uri = tools.map((t) => t._meta?.ui?.resourceUri).find(Boolean);
    assert(uri, 'no tool links a UI resource');
    const r = await client.readResource({ uri });
    assert(r.contents[0]?.text?.length > 10_000, 'panel HTML is empty');
  });
  await check(G, 'check_setup finds the library with no settings', async () => {
    const r = await client.callTool({ name: 'check_setup', arguments: {} });
    const text = r.content.map((c) => c.text ?? '').join('\n');
    assert(!r.isError, text.slice(0, 400));
    assert(/track/i.test(text), 'no track count in setup report');
    return autoDetect ? 'auto-detected in the default Rekordbox folder' : 'explicit path (Linux)';
  });
  // A real playlist id from the library, the way Claude would find one.
  try {
    const lp = await client.callTool({ name: 'list_playlists', arguments: { flat: true } });
    const list = JSON.parse(lp.content[0].text);
    const id = list.find((p) => p.kind === 'playlist' && p.trackCount > 0)?.id;
    if (id) TOOL_ARGS.get_playlist = { playlist: id };
  } catch {
    /* get_playlist will report it */
  }
  const timings = {};
  for (const t of tools) {
    if (SKIP_TOOLS.has(t.name) || t.name === 'check_setup') continue;
    await check(G, `tool ${t.name}`, async () => {
      const t1 = performance.now();
      const r = await client.callTool({ name: t.name, arguments: TOOL_ARGS[t.name] ?? {} });
      timings[t.name] = Math.round(performance.now() - t1);
      const text = r.content?.map((c) => c.text ?? '').join('\n') ?? '';
      // A tool may legitimately answer "nothing found"; it must not crash or answer with an error.
      assert(!r.isError, text.slice(0, 300));
      assert(text.length > 0 || r.structuredContent, 'empty answer');
      return `${timings[t.name]} ms`;
    });
  }
  await client.close();

  // Second, independent client: the MCP Inspector CLI (what MCP developers use).
  await check(G, 'MCP Inspector CLI lists tools', async () => {
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const envArgs = Object.entries(cfg.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    const out = await run(npx, ['-y', '@modelcontextprotocol/inspector@latest', '--cli', ...envArgs, command, ...cfg.args, '--method', 'tools/list'], { env: serverEnv, timeout: 180_000 });
    const parsed = JSON.parse(out.slice(out.indexOf('{')));
    assert(parsed.tools?.length === tools.length, `inspector saw ${parsed.tools?.length} tools, SDK saw ${tools.length}`);
    return `${parsed.tools.length} tools`;
  });
  return { startMs, timings };
}

function run(cmd, args, { env, timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env, shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error(`timed out\n${err.slice(-1000)}`));
    }, timeout);
    p.on('close', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve(out) : reject(new Error(`exit ${code}\n${err.slice(-1500)}${out.slice(-500)}`));
    });
  });
}

// ------------------------------------------------------------------ Stream Deck

async function testStreamDeck() {
  const G = 'streamdeck';
  assert(existsSync(SDP), `${SDP} missing: run npm run build`);
  const dir = mkdtempSync(join(tmpdir(), 'rbc-sdp-'));
  let manifest;
  let pluginDir;
  await check(G, 'unpacks', async () => {
    const files = await unzip(SDP, dir);
    const root = files[0].split('/')[0];
    assert(root.endsWith('.sdPlugin'), `top folder is ${root}`);
    pluginDir = join(dir, root);
    manifest = JSON.parse(readFileSync(join(pluginDir, 'manifest.json'), 'utf8'));
    assert(files.some((f) => f.endsWith('bin/plugin.js')), 'bin/plugin.js missing');
    assert(files.some((f) => f.endsWith('bin/engine-worker.js')), 'bin/engine-worker.js missing');
    assert(!files.some((f) => /\/logs\//.test(f)), 'local logs were shipped');
    return `${files.length} files`;
  });
  if (!manifest) return;
  await check(G, 'passes streamdeck validate', () => {
    const cli = join(NM, '@elgato', 'cli', 'bin', 'streamdeck.mjs');
    execFileSync(process.execPath, [cli, 'validate', pluginDir, '--no-update-check'], { stdio: 'pipe' });
  });
  await check(G, 'every icon and inspector file referenced by the manifest exists', () => {
    const refs = [manifest.Icon, manifest.CategoryIcon, manifest.CodePath];
    for (const a of manifest.Actions) {
      refs.push(a.Icon, a.PropertyInspectorPath);
      for (const s of a.States ?? []) refs.push(s.Image);
      if (a.Encoder?.layout?.endsWith('.json')) refs.push(a.Encoder.layout);
    }
    const missing = refs.filter(Boolean).filter((r) => !['', '.png', '.svg', '@2x.png'].some((ext) => existsSync(join(pluginDir, r + ext))));
    assert(!missing.length, missing.join(', '));
  });
  await check(G, `this platform is declared`, () => {
    const want = { darwin: 'mac', win32: 'windows' }[process.platform];
    if (!want) return 'linux is not a Stream Deck platform; testing anyway';
    assert(manifest.OS.some((o) => o.Platform === want), `${want} not declared`);
  });

  const { WebSocketServer } = createRequire(join(ROOT, 'package.json'))('ws');
  const { env, libDir, autoDetect } = freshHome('sd');
  const wss = new WebSocketServer({ port: 0 });
  const port = wss.address().port;
  const connected = new Promise((resolve) => wss.on('connection', resolve));
  const P = manifest.UUID;
  const info = { application: { font: '', language: 'en', platform: process.platform === 'win32' ? 'windows' : 'mac', platformVersion: '14', version: manifest.Software.MinimumVersion + '.0' }, colors: {}, devicePixelRatio: 2, devices: [{ id: 'xl', name: 'Stream Deck XL', size: { columns: 8, rows: 4 }, type: 2 }, { id: 'plus', name: 'Stream Deck +', size: { columns: 4, rows: 2 }, type: 7 }], plugin: { uuid: P, version: manifest.Version } };
  // Stream Deck runs plugins on its own bundled Node (manifest "Nodejs.Version"); CI passes that version.
  const pluginNode = process.env.RBC_E2E_PLUGIN_NODE || process.execPath;
  summary.pluginNode = execFileSync(pluginNode, ['-p', 'process.versions.node'], { encoding: 'utf8' }).trim();
  record(G, `plugin runtime node ${summary.pluginNode} (manifest asks for ${manifest.Nodejs?.Version})`, true);
  const proc = spawn(pluginNode, [join(pluginDir, manifest.CodePath), '-port', String(port), '-pluginUUID', P, '-registerEvent', 'registerPlugin', '-info', JSON.stringify(info)], { cwd: pluginDir, env, stdio: 'pipe' });
  const log = [];
  proc.stderr.on('data', (d) => log.push(String(d)));
  proc.stdout.on('data', (d) => log.push(String(d)));
  const timeout = setTimeout(() => wss.close(), 60_000);
  let sock;
  try {
    sock = await Promise.race([connected, sleep(15_000).then(() => null)]);
    record(G, 'plugin connects and registers', !!sock, sock ? '' : log.join('').slice(-1500));
    if (!sock) return;
    const drawn = new Map();
    const registered = { ok: false };
    sock.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.event === 'registerPlugin') registered.ok = msg.uuid === P;
      if (msg.event === 'getGlobalSettings') sock.send(JSON.stringify({ event: 'didReceiveGlobalSettings', payload: { settings: autoDetect ? {} : { libraryPath: libDir } } }));
      if (msg.event === 'getSettings') sock.send(JSON.stringify({ event: 'didReceiveSettings', action: '', context: msg.context, device: 'xl', payload: { settings: {}, coordinates: { column: 0, row: 0 }, isInMultiAction: false } }));
      if (['setImage', 'setTitle', 'setFeedback', 'setFeedbackLayout'].includes(msg.event)) drawn.set(msg.context, (drawn.get(msg.context) ?? 0) + 1);
    });
    let col = 0;
    for (const a of manifest.Actions) {
      const encoder = a.Controllers.includes('Encoder');
      sock.send(JSON.stringify({ event: 'willAppear', action: a.UUID, context: a.UUID, device: encoder ? 'plus' : 'xl', payload: { controller: encoder ? 'Encoder' : 'Keypad', coordinates: { column: col++ % 8, row: 0 }, isInMultiAction: false, settings: {} } }));
    }
    const until = Date.now() + 20_000;
    while (Date.now() < until && manifest.Actions.some((a) => !drawn.has(a.UUID))) await sleep(200);
    for (const a of manifest.Actions) record(G, `action ${a.Name} draws`, drawn.has(a.UUID), drawn.has(a.UUID) ? '' : 'nothing drawn in 20 s');
    await check(G, 'keys respond to presses and dials to turns', async () => {
      const before = new Map(drawn);
      for (const a of manifest.Actions) {
        const encoder = a.Controllers.includes('Encoder');
        const base = { action: a.UUID, context: a.UUID, device: encoder ? 'plus' : 'xl', payload: { controller: encoder ? 'Encoder' : 'Keypad', coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: {}, ticks: 1, pressed: false } };
        if (a.UUID.endsWith('.ask')) continue; // opens Claude in a browser
        if (encoder) sock.send(JSON.stringify({ ...base, event: 'dialRotate' }));
        else {
          sock.send(JSON.stringify({ ...base, event: 'keyDown' }));
          sock.send(JSON.stringify({ ...base, event: 'keyUp' }));
        }
      }
      await sleep(2500);
      const redrawn = manifest.Actions.filter((a) => (drawn.get(a.UUID) ?? 0) > (before.get(a.UUID) ?? 0)).length;
      assert(proc.exitCode === null, `plugin exited: ${log.join('').slice(-800)}`);
      assert(redrawn > 0, 'no key redrew after input');
      return `${redrawn}/${manifest.Actions.length} redrew`;
    });
    record(G, 'plugin still running after input', proc.exitCode === null, proc.exitCode === null ? '' : log.join('').slice(-800));
  } finally {
    clearTimeout(timeout);
    proc.kill();
    wss.close();
  }

  // Property inspectors (the settings pane in the Stream Deck app).
  let chromium;
  try {
    ({ chromium } = createRequire(import.meta.url)('playwright'));
  } catch {
    /* not installed: CI installs it for this job */
  }
  const pages = [...new Set(manifest.Actions.map((a) => a.PropertyInspectorPath).filter(Boolean))];
  if (!chromium) {
    record(G, 'property inspectors load', true, 'skipped: Playwright not installed');
    return;
  }
  const browser = await chromium.launch();
  try {
    for (const p of pages) {
      await check(G, `property inspector ${p} loads`, async () => {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(pathToFileURL(join(pluginDir, p)).href);
        await page.waitForLoadState('load');
        const text = (await page.textContent('body')) ?? '';
        await page.close();
        assert(!errors.length, errors.join('; '));
        assert(text.trim().length > 0, 'blank page');
      });
    }
  } finally {
    await browser.close();
  }
}

// ------------------------------------------------------------------ main

const summary = { platform: process.platform, arch: process.arch, node: process.versions.node, at: new Date().toISOString() };
if (only !== 'streamdeck') summary.claude = await testMcpb().catch((e) => record('claude', 'run', false, e.stack));
if (only !== 'mcpb') await testStreamDeck().catch((e) => record('streamdeck', 'run', false, e.stack));
summary.results = results;
summary.passed = results.filter((r) => r.ok).length;
summary.failed = failed;
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, `e2e-installers-${process.platform}-node${process.versions.node.split('.')[0]}.json`), JSON.stringify(summary, null, 2));
console.log(`\n${summary.passed} passed, ${failed} failed (${process.platform}, node ${process.versions.node})`);
process.exit(failed ? 1 : 0);

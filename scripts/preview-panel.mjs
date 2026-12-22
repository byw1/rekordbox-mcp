// Dev tool: renders the in-chat panel with real tool results in headless Chrome.
// Usage: node scripts/preview-panel.mjs [outDir]   (needs `npm run build` first)
import { build } from 'esbuild';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? join(root, 'out', 'preview');
mkdirSync(out, { recursive: true });

// Test library + a real analysis file for track 1
const lib = mkdtempSync(join(tmpdir(), 'rbc-prev-'));
cpSync(join(root, 'packages/core/test/fixtures/small/master.db'), join(lib, 'master.db'));
const anlz = join(lib, 'share/PIONEER/USBANLZ/001/x');
mkdirSync(anlz, { recursive: true });
for (const f of ['ANLZ0000.DAT', 'ANLZ0000.EXT']) cpSync(join(root, 'packages/core/test/fixtures/anlz', f), join(anlz, f));

const client = new Client({ name: 'preview', version: '1' });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [join(root, 'packages/mcp/dist/bundle/server/index.mjs')],
  env: { ...process.env, RBC_LIBRARY_PATH: lib, HOME: lib, APPDATA: lib, RBC_NO_UPDATE_CHECK: '1' },
}));
const call = (name, args = {}) => client.callTool({ name, arguments: args });
const results = {
  setup: await call('check_setup'),
  overview: await call('library_overview'),
  tracks: await call('suggest_next_tracks', { track: '1', limit: 8 }),
  track: await call('get_track', { track: '1' }),
  set: await call('build_set', { durationMin: 60, shape: 'warmup', name: 'Friday warm-up' }),
  transitions: await call('plan_transitions', { from: '1', to: '3' }),
  gigs: await call('gig_insights'),
  crates: await call('smart_crates'),
  wrapped: await call('dj_wrapped', { djName: 'DJ Sample' }),
  'share-set': await call('share_set', { trackIds: ['1', '2', '3', '4', '5'] }),
  'health-score': await call('health_score'),
  librarycheck: await call('share_library_check', { rekordboxVersion: '7.3.0' }),
};
results.changes = await call('edit_library', { changes: [
  { op: 'createPlaylist', name: 'Sunday Sunset', trackIds: ['1', '2', '3', '4'] },
  { op: 'renamePlaylist', playlist: 'Bangers', name: 'Big Bangers' },
  { op: 'setRating', trackIds: ['2', '3'], rating: 4 },
  { op: 'addMyTag', trackIds: ['2'], tag: 'Warm up' },
] });
results.applied = await call('apply_library_edit', { planId: JSON.parse(results.changes.content[0].text).planId });
// Ease of use: welcome tour, library picker, undo timeline, settings, a one-click fix
results.welcome = await call('welcome');
results.libraries = await call('switch_library');
results.history = await call('edit_history');
results.settings = await call('companion_settings', { shortReplies: true });
results.problem = await call('switch_library', { use: 'Gig SSD' });
await call('companion_settings', { shortReplies: false });
const booth = await call('companion_settings', { theme: 'booth' });
await client.close();
// Booth theme versions of a few views (the panel reads the saved look on load)
for (const v of ['welcome', 'set', 'tracks', 'history']) results[`${v}-booth`] = { ...results[v], booth: true, structuredContent: { ...results[v].structuredContent, ...(v === 'welcome' ? { prefs: { ...results[v].structuredContent.prefs, theme: 'booth' } } : {}) } };

const panel = readFileSync(join(root, 'packages/mcp/dist/bundle/server/panel.html'), 'utf8');
const harnessJs = (await build({
  stdin: {
    contents: `
      import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
      const RESULT = window.__RESULT__;
      const iframe = document.querySelector('iframe');
      const bridge = new AppBridge(null, { name: 'preview', version: '1' }, { serverTools: {}, downloadFile: {} }, {
        hostContext: { theme: window.__THEME__, displayMode: 'inline', locale: window.__LOCALE__ },
      });
      bridge.oninitialized = () => bridge.sendToolResult(RESULT);
      bridge.onsizechange = ({ height }) => { if (height) iframe.style.height = height + 'px'; };
      bridge.oncalltool = async (req) => (req?.name === 'companion_settings' ? window.__SETTINGS__ : window.__TRACK__);
      bridge.connect(new PostMessageTransport(iframe.contentWindow, iframe.contentWindow));
    `,
    resolveDir: root,
    loader: 'js',
  },
  bundle: true, format: 'esm', platform: 'browser', write: false,
})).outputFiles[0].text;

const chrome = process.env.CHROME ?? 'google-chrome';
for (const theme of ['light', 'dark']) {
  for (const [name, res] of Object.entries(results)) {
    const html = `<!doctype html><html><body style="margin:0;background:${theme === 'dark' ? '#262624' : '#faf9f5'};color-scheme:${theme}">
      <iframe style="width:640px;height:900px;border:0;display:block" srcdoc="${panel.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>
      <script>window.__RESULT__=${JSON.stringify(res)};window.__TRACK__=${JSON.stringify(results.track)};window.__THEME__=${JSON.stringify(theme)};window.__SETTINGS__=${JSON.stringify(res.booth ? booth : results.settings)};window.__LOCALE__=${JSON.stringify(process.env.LOCALE ?? 'en-US')};</script>
      <script type="module">${harnessJs}</script></body></html>`;
    const file = join(out, `${name}-${theme}.html`);
    writeFileSync(file, html);
    execFileSync(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=640,900',
      '--virtual-time-budget=4000', `--screenshot=${join(out, `${name}-${theme}.png`)}`, `file://${file}`], { stdio: 'ignore' });
  }
}
console.log('previews in', out);

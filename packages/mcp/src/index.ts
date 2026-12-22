/**
 * Entry point for the Claude Desktop extension. Speaks MCP over stdio.
 * Everything human-readable goes to stderr; stdout is reserved for MCP.
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { join } from 'node:path';
import { checkForUpdate, companionDir, demoRequested, demoStateDir, demoStateFor, effectiveLibraryPath, ensureDemoLibrary, ErrorLog, isDemoLibrary, LibraryEditor, RekordboxLibrary, SharedStore, Telemetry } from '@rekordbox-companion/core';
import { PluginHost } from '@rekordbox-companion/plugin-api/host';
import { createServer, defaultPanelLoader, VERSION } from './server.js';
import { parseToolSet } from './tool-sets.js';

const log = (msg: string): void => {
  process.stderr.write(`[rekordbox-companion] ${msg}\n`);
};

const setting = (v: string | undefined): string | null => (v && !v.trim().startsWith('${') ? v.trim().toLowerCase() : null);
// Usage statistics are off unless the user turns them on (setting or usage_stats tool).
// RBC_TELEMETRY=off is a hard off switch (e.g. for managed machines and CI).
const statsSetting = setting(process.env.RBC_USAGE_STATS);
const telemetry = new Telemetry({
  app: 'claude-extension',
  version: VERSION,
  forced: setting(process.env.RBC_TELEMETRY) === 'off' ? false : statsSetting === 'true' ? true : undefined,
});
const errors = new ErrorLog();

let libraryPromise: Promise<RekordboxLibrary> | null = null;

const rawOverride = process.env.RBC_LIBRARY_PATH?.trim() || null;
// Claude leaves the placeholder in place when the optional setting is empty.
const libraryPath = rawOverride && !rawOverride.startsWith('${') ? rawOverride : null;

// RBC_DEMO=1: a made-up library to try things on. Its sets, preferences and
// backups live in the demo's own folder, away from the real ones.
const demo = demoRequested();
const store = new SharedStore(demo ? demoStateDir() : undefined);

/** The library to open: the one picked in the panel (if still there), else the setting, else automatic. */
async function libraryToOpen(): Promise<string | null> {
  const want = effectiveLibraryPath(libraryPath, store.dir);
  if (want.chosen) return want.path;
  return demo ? ensureDemoLibrary() : want.path;
}

async function openLibrary(): Promise<RekordboxLibrary> {
  return RekordboxLibrary.open({ path: await libraryToOpen(), cacheDir: join(companionDir(), 'cache'), worker: true });
}

async function getLibrary(): Promise<RekordboxLibrary> {
  if (!libraryPromise) {
    libraryPromise = openLibrary().then(
      (lib) => {
        const s = lib.stats();
        telemetry.setContext({ rekordboxDbVersion: s.rekordboxDbVersion, tracks: s.tracks });
        log(`loaded ${s.tracks} tracks from ${s.dbPath} in ${s.loadMs}ms`);
        return lib;
      },
      (e: unknown) => {
        libraryPromise = null; // retry next call (e.g. after Rekordbox is installed)
        throw e;
      },
    );
  }
  const lib = await libraryPromise;
  if (await lib.refresh()) log('library changed on disk; reloaded');
  return lib;
}

let editor: LibraryEditor | null = null;

async function getEditor(): Promise<LibraryEditor> {
  const lib = await getLibrary();
  if (!editor || editor.location.dbPath !== lib.location.dbPath) {
    // The demo is never open in Rekordbox, so its changes can always be applied.
    editor = new LibraryEditor(lib.location, isDemoLibrary(lib.location.dbPath) ? { dir: demoStateFor(lib.location.dbPath), isRunning: async () => false } : {});
    // Finish or undo a change that a crash interrupted last time.
    const r = await editor.recover().catch((e: Error) => ({ outcome: 'error', message: e.message }));
    if (r.outcome !== 'clean') {
      log(`write recovery: ${r.outcome}: ${r.message}`);
      await lib.refresh();
    }
  }
  return editor;
}

// Optional setting "Check for updates" (on by default). Claude passes "false" when unticked.
const updateSetting = (process.env.RBC_UPDATE_CHECK ?? '').trim().toLowerCase();
const updatesOn = updateSetting !== 'false' && updateSetting !== '0';
const checkUpdate = updatesOn ? () => checkForUpdate({ current: VERSION }) : undefined;

const panelUrl = new URL('./panel.html', import.meta.url);

// Community plugins the DJ turned on (none by default). A broken one is skipped.
const plugins = new PluginHost({ dir: store.dir, log });
await plugins.load();

/** Called after the DJ picks another library: the next question opens it. */
async function switchLibrary(): Promise<void> {
  libraryPromise = null;
  editor = null;
  await getLibrary().catch((e: Error) => log(`could not open the chosen library: ${e.message}`));
}

serveStdio(
  () =>
    createServer({
      getLibrary,
      getEditor,
      store,
      libraryPath,
      exportDir: demo ? join(demoStateDir(), 'exports') : undefined,
      telemetry,
      errors,
      checkUpdate,
      switchLibrary,
      plugins,
      loadPanel: () => defaultPanelLoader(panelUrl),
      log,
      tools: parseToolSet(process.env.RBC_TOOLS),
    }),
  { onerror: (e) => log(`transport error: ${e.message}`) },
);

// Warm up in the background so the first question is instant, and recover
// any interrupted write before the user starts asking.
getLibrary()
  .then((lib) => (lib.isDevice ? null : getEditor()))
  .catch((e: Error) => log(`library not loaded yet: ${e.message}`));

// Send finished days of opted-in statistics (no-op when off or with no endpoint).
setTimeout(() => void telemetry.flush().catch(() => 0), 60_000).unref();

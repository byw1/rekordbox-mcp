/**
 * Entry point for the Claude Desktop extension. Speaks MCP over stdio.
 * Everything human-readable goes to stderr; stdout is reserved for MCP.
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { checkForUpdate, LibraryEditor, RekordboxLibrary, SharedStore } from '@rekordbox-companion/core';
import { createServer, defaultPanelLoader, VERSION } from './server.js';

const log = (msg: string): void => {
  process.stderr.write(`[rekordbox-companion] ${msg}\n`);
};

let libraryPromise: Promise<RekordboxLibrary> | null = null;

const rawOverride = process.env.RBC_LIBRARY_PATH?.trim() || null;
// Claude leaves the placeholder in place when the optional setting is empty.
const libraryPath = rawOverride && !rawOverride.startsWith('${') ? rawOverride : null;

async function getLibrary(): Promise<RekordboxLibrary> {
  if (!libraryPromise) {
    libraryPromise = RekordboxLibrary.open({ path: libraryPath }).then(
      (lib) => {
        const s = lib.stats();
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
  if (!editor || editor.location.dbPath !== lib.location.dbPath) editor = new LibraryEditor(lib.location);
  return editor;
}

// Optional setting "Check for updates" (on by default). Claude passes "false" when unticked.
const updateSetting = (process.env.RBC_UPDATE_CHECK ?? '').trim().toLowerCase();
const updatesOn = updateSetting !== 'false' && updateSetting !== '0';
const checkUpdate = updatesOn ? () => checkForUpdate({ current: VERSION }) : undefined;

const panelUrl = new URL('./panel.html', import.meta.url);
const store = new SharedStore();

serveStdio(
  () =>
    createServer({
      getLibrary,
      getEditor,
      store,
      libraryPath,
      checkUpdate,
      loadPanel: () => defaultPanelLoader(panelUrl),
      log,
    }),
  { onerror: (e) => log(`transport error: ${e.message}`) },
);

// Warm up in the background so the first question is instant.
getLibrary().catch((e: Error) => log(`library not loaded yet: ${e.message}`));

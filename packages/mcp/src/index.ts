/**
 * Entry point for the Claude Desktop extension. Speaks MCP over stdio.
 * Everything human-readable goes to stderr; stdout is reserved for MCP.
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { LibraryEditor, RekordboxLibrary, SharedStore } from '@rekordbox-companion/core';
import { createServer, defaultPanelLoader } from './server.js';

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
  if (!editor || editor.location.dbPath !== lib.location.dbPath) {
    editor = new LibraryEditor(lib.location);
    // Finish or undo a change that a crash interrupted last time.
    const r = await editor.recover().catch((e: Error) => ({ outcome: 'error', message: e.message }));
    if (r.outcome !== 'clean') {
      log(`write recovery: ${r.outcome}: ${r.message}`);
      await lib.refresh();
    }
  }
  return editor;
}

const panelUrl = new URL('./panel.html', import.meta.url);
const store = new SharedStore();

serveStdio(
  () =>
    createServer({
      getLibrary,
      getEditor,
      store,
      libraryPath,
      loadPanel: () => defaultPanelLoader(panelUrl),
      log,
    }),
  { onerror: (e) => log(`transport error: ${e.message}`) },
);

// Warm up in the background so the first question is instant, and recover
// any interrupted write before the user starts asking.
getEditor().catch((e: Error) => log(`library not loaded yet: ${e.message}`));

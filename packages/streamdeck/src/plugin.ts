/**
 * Rekordbox Companion for Stream Deck.
 *
 * Uses the same read-only core as the Claude extension. Keys and dials show the
 * last played track, what to mix next, sets you planned with Claude, a set
 * timer and session stats.
 */
import { readFileSync } from 'node:fs';
import streamDeck from '@elgato/streamdeck';
import { checkForUpdate } from '@rekordbox-companion/core';
import { registerAll } from './actions.js';
import { Companion, type GlobalSettings } from './companion.js';
import { setKeyLang } from './i18n.js';

const companion = new Companion(streamDeck.logger);
registerAll(companion);

streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>((ev) => {
  void companion.applySettings(ev.settings);
});

await streamDeck.connect();
setKeyLang(streamDeck.info.application.language);
const settings = await streamDeck.settings.getGlobalSettings<GlobalSettings>();
await companion.applySettings(settings);
companion.start();

// Optional daily "newer version?" check, shown in the key settings panel.
let version = '0.0.0';
try {
  version = (JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')) as { Version: string }).Version;
} catch {
  // running outside the .sdPlugin folder (tests)
}
companion.setUpdateChecker(() => checkForUpdate({ current: version }));
setInterval(() => void companion.checkUpdate(), 6 * 60 * 60 * 1000).unref?.();

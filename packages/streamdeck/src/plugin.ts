/**
 * Rekordbox Companion for Stream Deck.
 *
 * Uses the same read-only core as the Claude extension. Keys and dials show the
 * last played track, what to mix next, sets you planned with Claude, a set
 * timer and session stats.
 */
import streamDeck from '@elgato/streamdeck';
import { registerAll } from './actions.js';
import { Companion, type GlobalSettings } from './companion.js';

const companion = new Companion(streamDeck.logger);
registerAll(companion);

streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>((ev) => {
  void companion.applySettings(ev.settings);
});

await streamDeck.connect();
const settings = await streamDeck.settings.getGlobalSettings<GlobalSettings>();
await companion.applySettings(settings);
companion.start();

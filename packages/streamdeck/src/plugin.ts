/**
 * Rekordbox Companion for Stream Deck.
 *
 * Uses the same read-only core as the Claude extension. Keys show the last
 * played track, what to play next (from a set you saved with Claude, or a live
 * harmonic suggestion), and set progress.
 */
import streamDeck, { SingletonAction, type KeyAction, type KeyDownEvent, type SendToPluginEvent, type WillAppearEvent, type WillDisappearEvent } from '@elgato/streamdeck';
import { explainError, RekordboxLibrary, SharedStore, type PublicTrack, type SavedSet, type SetTrack, toPublic } from '@rekordbox-companion/core';
import { renderKey, type KeyFace } from './render.js';

type JsonObject = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

type GlobalSettings = { libraryPath?: string };

const POLL_MS = 3000;

function bpmText(b: number): string {
  return b ? String(Math.round(b)) : '–'; // whole BPM reads best on a key
}

class Companion {
  lib: RekordboxLibrary | null = null;
  error: string | null = null;
  errorFix: string | null = null;
  errorCode: string | null = null;
  store = new SharedStore();
  active: (SavedSet & { position: number }) | null = null;
  lastPlayed: PublicTrack | null = null;
  suggestions: PublicTrack[] = [];
  suggestionIndex = 0;
  private libraryPath: string | null = null;
  private opening: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private listeners = new Set<() => void>();

  onChange(fn: () => void): void {
    this.listeners.add(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  async setLibraryPath(path: string | null): Promise<void> {
    this.libraryPath = path?.trim() || null;
    this.lib?.close();
    this.lib = null;
    await this.tick();
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), POLL_MS);
  }

  private async ensureLibrary(): Promise<void> {
    if (this.lib) {
      await this.lib.refresh();
      return;
    }
    if (!this.opening) {
      this.opening = RekordboxLibrary.open({ path: this.libraryPath })
        .then((lib) => {
          this.lib = lib;
          this.error = null;
          this.errorFix = null;
          this.errorCode = null;
          streamDeck.logger.info(`Loaded ${lib.size} tracks from ${lib.location.dbPath}`);
        })
        .catch((e: Error) => {
          const problem = explainError(e);
          this.error = problem.title;
          this.errorFix = problem.fix || null;
          this.errorCode = problem.code;
          streamDeck.logger.warn(`Library not loaded: ${e.message}`);
        })
        .finally(() => {
          this.opening = null;
        });
    }
    await this.opening;
  }

  async tick(): Promise<void> {
    try {
      await this.ensureLibrary();
      const a = await this.store.getActive();
      this.active = a ? { ...a.set, position: a.position } : null;
      const lp = this.lib?.lastPlayed();
      const changed = (lp?.track.id ?? null) !== (this.lastPlayed?.id ?? null);
      this.lastPlayed = lp ? toPublic(lp.track) : null;
      if (changed || !this.suggestions.length) {
        this.suggestions = this.lastPlayed && this.lib ? this.lib.suggestNext(this.lastPlayed.id, { limit: 5 }).map((s) => s.track) : [];
        this.suggestionIndex = 0;
      }
    } catch (e) {
      streamDeck.logger.error(`tick failed: ${(e as Error).message}`);
    }
    this.emit();
  }

  /** What the Next Up key should show. */
  next(): { track: SetTrack | PublicTrack; label: string; progress?: number } | null {
    if (this.active && this.active.tracks.length) {
      const i = Math.min(this.active.position + 1, this.active.tracks.length - 1);
      const done = this.active.position >= this.active.tracks.length - 1;
      return {
        track: this.active.tracks[i]!,
        label: done ? 'Set done' : `Next · ${i + 1}/${this.active.tracks.length}`,
        progress: (this.active.position + 1) / this.active.tracks.length,
      };
    }
    const s = this.suggestions[this.suggestionIndex];
    return s ? { track: s, label: `Mix next ${this.suggestionIndex + 1}/${this.suggestions.length}` } : null;
  }

  status(): Record<string, unknown> {
    return {
      connected: !!this.lib,
      tracks: this.lib?.size ?? 0,
      path: this.lib?.location.dbPath ?? null,
      error: this.error,
      fix: this.errorFix,
      activeSet: this.active ? { name: this.active.name, position: this.active.position + 1, total: this.active.tracks.length } : null,
      lastPlayed: this.lastPlayed ? `${this.lastPlayed.artist} – ${this.lastPlayed.title}` : null,
    };
  }
}

const companion = new Companion();

/** Two or three words that fit on a key; the settings panel has the full story. */
const SHORT_ERRORS: Record<string, string> = {
  'drive-not-connected': 'Plug in drive',
  'not-installed': 'No Rekordbox',
  'never-opened': 'Open Rekordbox',
  'rekordbox-5': 'Needs RB 6/7',
  'permission-denied': 'No access',
  'busy-saving': 'Retrying…',
  'cannot-unlock': 'Update needed',
};

function errorFace(label: string): KeyFace {
  const title = companion.error ? (SHORT_ERRORS[companion.errorCode ?? ''] ?? 'Library not found') : 'Loading library…';
  return { label, title, muted: true };
}

function trackFace(label: string, t: SetTrack | PublicTrack, progress?: number): KeyFace {
  return { label, big: bpmText(t.bpm), camelot: t.camelot, title: t.title, sub: t.artist, progress };
}

abstract class CompanionAction extends SingletonAction {
  abstract face(): KeyFace;

  constructor() {
    super();
    companion.onChange(() => this.redraw());
  }

  private drawn = new Map<string, string>();

  redraw(): void {
    const img = renderKey(this.face());
    for (const a of this.actions) {
      if (!a.isKey() || this.drawn.get(a.id) === img) continue; // only send changes
      this.drawn.set(a.id, img);
      void (a as KeyAction<JsonObject>).setImage(img);
    }
  }

  override onWillAppear(ev: WillAppearEvent): void {
    const img = renderKey(this.face());
    this.drawn.set(ev.action.id, img);
    if (ev.action.isKey()) void ev.action.setImage(img);
    companion.start();
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    this.drawn.delete(ev.action.id);
  }

  override async onSendToPlugin(ev: SendToPluginEvent<{ type?: string; path?: string }, JsonObject>): Promise<void> {
    if (ev.payload?.type === 'setLibraryPath') {
      await streamDeck.settings.setGlobalSettings<GlobalSettings>({ libraryPath: ev.payload.path ?? '' });
      await companion.setLibraryPath(ev.payload.path ?? null);
    } else if (ev.payload?.type === 'refresh') {
      await companion.tick();
    }
    await streamDeck.ui.sendToPropertyInspector(companion.status() as never);
  }

  override async onPropertyInspectorDidAppear(): Promise<void> {
    await streamDeck.ui.sendToPropertyInspector(companion.status() as never);
  }
}

class LastPlayedAction extends CompanionAction {
  override readonly manifestId = 'com.byw1.rekordbox-companion.now';

  face(): KeyFace {
    if (!companion.lib) return errorFace('Last played');
    const t = companion.lastPlayed;
    return t ? trackFace('Last played', t) : { label: 'Last played', title: 'No history yet', muted: true };
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    await companion.tick();
    await ev.action.showOk();
  }
}

class NextUpAction extends CompanionAction {
  override readonly manifestId = 'com.byw1.rekordbox-companion.next';

  face(): KeyFace {
    if (!companion.lib) return errorFace('Next up');
    const n = companion.next();
    return n ? trackFace(n.label, n.track, n.progress) : { label: 'Next up', title: 'Play a track or save a set in Claude', muted: true };
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    if (companion.active) {
      await companion.store.step(+1);
    } else if (companion.suggestions.length) {
      companion.suggestionIndex = (companion.suggestionIndex + 1) % companion.suggestions.length;
    } else {
      await ev.action.showAlert();
      return;
    }
    await companion.tick();
  }
}

class StepBackAction extends CompanionAction {
  override readonly manifestId = 'com.byw1.rekordbox-companion.prev';

  face(): KeyFace {
    if (!companion.active) return { label: 'Step back', title: 'No active set', muted: true };
    const cur = companion.active.tracks[companion.active.position];
    return cur ? { label: `Now · ${companion.active.position + 1}/${companion.active.tracks.length}`, title: cur.title, sub: cur.artist, camelot: cur.camelot } : { label: 'Step back', muted: true };
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    if (!companion.active) {
      await ev.action.showAlert();
      return;
    }
    await companion.store.step(-1);
    await companion.tick();
  }
}

class SetProgressAction extends CompanionAction {
  override readonly manifestId = 'com.byw1.rekordbox-companion.set';

  face(): KeyFace {
    const a = companion.active;
    if (!a) return { label: 'Set', title: 'Ask Claude to build and save a set', muted: true };
    const remaining = a.tracks.slice(a.position).reduce((s, t) => s + t.durationSec, 0);
    return { label: 'Set', big: `${a.position + 1}/${a.tracks.length}`, title: a.name, sub: `${Math.round(remaining / 60)} min left`, progress: (a.position + 1) / a.tracks.length };
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    if (!companion.active) {
      await ev.action.showAlert();
      return;
    }
    await companion.store.setActive(companion.active.id, 0);
    await companion.tick();
    await ev.action.showOk();
  }
}

streamDeck.actions.registerAction(new LastPlayedAction());
streamDeck.actions.registerAction(new NextUpAction());
streamDeck.actions.registerAction(new StepBackAction());
streamDeck.actions.registerAction(new SetProgressAction());

streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>((ev) => {
  void companion.setLibraryPath(ev.settings.libraryPath ?? null);
});

await streamDeck.connect();
const settings = await streamDeck.settings.getGlobalSettings<GlobalSettings>();
await companion.setLibraryPath(settings.libraryPath ?? null);
companion.start();

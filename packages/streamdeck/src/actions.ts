/**
 * Every key and dial. Each instance can have its own settings (e.g. a Mix Pick
 * key set to "Energy up" next to one set to "Same key"), so faces are drawn
 * per instance and only sent when they change.
 */
import streamDeck, {
  SingletonAction,
  type DialAction,
  type DialDownEvent,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type KeyAction,
  type KeyDownEvent,
  type KeyUpEvent,
  type SendToPluginEvent,
  type TouchTapEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from '@elgato/streamdeck';
import { estimateEnergy, type PublicTrack, type SetTrack } from '@rekordbox-companion/core';
import { ASK_PRESETS, askUrl, fillPrompt, type AskTarget } from './ask.js';
import { clock, Companion, mixModeLabel, nextMixMode, pickMix, type GlobalSettings, type MixMode } from './companion.js';
import { countdown, PHASE_COLOURS } from './live.js';
import { renderKey, renderStrip, renderTimeline, renderWheel, type KeyFace, type StripFace } from './render.js';

type JsonObject = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export type ActionSettings = {
  mode?: MixMode;
  playlistId?: string;
  bpm?: number;
  keyLock?: boolean;
  /** Ask Claude: preset id, custom prompt, key label, and where to open Claude */
  preset?: string;
  prompt?: string;
  label?: string;
  target?: AskTarget;
};

type GlobalMessage = { type?: string; path?: string; autoFollow?: boolean; historyLagSec?: number; warnSec?: number; dueSec?: number; flash?: boolean };

const HOLD_MS = 500;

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

function shortError(c: Companion): string {
  return c.error ? (SHORT_ERRORS[c.errorCode ?? ''] ?? 'Library not found') : 'Loading library…';
}
const P = 'com.byw1.rekordbox-companion';

function bpmText(b: number): string {
  return b ? String(Math.round(b)) : '–'; // whole BPM reads best on a key
}

function trackFace(label: string, t: SetTrack | PublicTrack, progress?: number, badge?: string): KeyFace {
  return { label, big: bpmText(t.bpm), camelot: t.camelot, title: t.title, sub: t.artist, progress, badge };
}

function trackStrip(label: string, t: SetTrack | PublicTrack, index?: string, progress?: number): StripFace {
  return { label, index, bpm: bpmText(t.bpm), camelot: t.camelot, title: t.title, sub: t.artist, progress };
}

interface Instance {
  settings: ActionSettings;
  drawn?: string;
  /** Scroll position for keys/dials that browse a list */
  index: number;
  downAt?: number;
}

abstract class CompanionAction extends SingletonAction<ActionSettings> {
  protected inst = new Map<string, Instance>();
  /** Faces that show a running clock redraw twice a second while visible. */
  protected live = false;
  private unclock: (() => void) | null = null;

  constructor(protected c: Companion) {
    super();
    c.onChange(() => this.redraw());
  }

  private syncClock(): void {
    if (!this.live) return;
    if (this.inst.size && !this.unclock) this.unclock = this.c.onClock(() => this.redraw());
    else if (!this.inst.size && this.unclock) {
      this.unclock();
      this.unclock = null;
    }
  }

  /** Amber frame when a mix is coming up, flashing red when it is due. */
  protected cueFrame(): Pick<KeyFace, 'frame' | 'flash'> {
    if (!this.c.lastPlayed) return {};
    const k = this.c.clock();
    if (k.phase === 'soon') return { frame: PHASE_COLOURS.soon };
    if (k.phase === 'due') return { frame: PHASE_COLOURS.due, flash: this.c.pulse() };
    return {};
  }

  /** Key face for one instance. */
  face(_i: Instance): KeyFace | string {
    return { label: '', muted: true };
  }

  /** Touch strip for one instance (dials only): a face, or a ready image. */
  strip(_i: Instance): StripFace | string {
    return { label: '', muted: true };
  }

  protected noLibrary(label: string): KeyFace {
    return { label, title: shortError(this.c), muted: true };
  }

  protected get(id: string): Instance {
    let i = this.inst.get(id);
    if (!i) this.inst.set(id, (i = { settings: {}, index: 0 }));
    return i;
  }

  redraw(only?: string): void {
    for (const a of this.actions) {
      if (only && a.id !== only) continue;
      const i = this.get(a.id);
      if (a.isDial()) {
        const f = this.strip(i);
        const img = typeof f === 'string' ? f : renderStrip(f);
        if (i.drawn === img) continue;
        i.drawn = img;
        void (a as DialAction<JsonObject>).setFeedback({ canvas: img });
      } else if (a.isKey()) {
        const f = this.face(i);
        const img = typeof f === 'string' ? f : renderKey(f);
        if (i.drawn === img) continue; // only send changes
        i.drawn = img;
        void (a as KeyAction<JsonObject>).setImage(img);
      }
    }
  }

  override onWillAppear(ev: WillAppearEvent<ActionSettings>): void {
    const i = this.get(ev.action.id);
    i.settings = ev.payload.settings ?? {};
    i.drawn = undefined;
    this.redraw(ev.action.id);
    this.c.start();
    this.syncClock();
  }

  override onWillDisappear(ev: WillDisappearEvent<ActionSettings>): void {
    this.inst.delete(ev.action.id);
    this.syncClock();
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<ActionSettings>): void {
    const i = this.get(ev.action.id);
    i.settings = ev.payload.settings ?? {};
    i.index = 0;
    this.redraw(ev.action.id);
  }

  override async onSendToPlugin(ev: SendToPluginEvent<GlobalMessage, ActionSettings>): Promise<void> {
    const p = ev.payload ?? {};
    if (p.type === 'setGlobal') {
      const cur = await streamDeck.settings.getGlobalSettings<GlobalSettings>();
      const next: GlobalSettings = { ...cur };
      if (p.path !== undefined) next.libraryPath = p.path;
      if (p.autoFollow !== undefined) next.autoFollow = p.autoFollow;
      for (const k of ['historyLagSec', 'warnSec', 'dueSec', 'flash'] as const) {
        if (p[k] !== undefined) (next as Record<string, unknown>)[k] = p[k];
      }
      await streamDeck.settings.setGlobalSettings<GlobalSettings>(next);
      await this.c.applySettings(next);
    } else if (p.type === 'refresh') {
      await this.c.tick();
    }
    await streamDeck.ui.sendToPropertyInspector(this.c.status() as never);
  }

  override async onPropertyInspectorDidAppear(): Promise<void> {
    await streamDeck.ui.sendToPropertyInspector(this.c.status() as never);
  }

  // Tap vs hold on keys: subclasses implement press()/hold().
  override onKeyDown(ev: KeyDownEvent<ActionSettings>): void {
    this.get(ev.action.id).downAt = Date.now();
  }

  override async onKeyUp(ev: KeyUpEvent<ActionSettings>): Promise<void> {
    const i = this.get(ev.action.id);
    const held = i.downAt !== undefined && Date.now() - i.downAt >= HOLD_MS;
    i.downAt = undefined;
    const ok = held ? await this.hold(i, ev.action.id) : await this.press(i, ev.action.id);
    if (ok === false) await (ev.action as KeyAction<JsonObject>).showAlert();
    else if (ok === 'ok') await (ev.action as KeyAction<JsonObject>).showOk();
    this.redraw(ev.action.id);
  }

  /** Short press. Return false to flash an alert, 'ok' for a tick. */
  async press(_i: Instance, _id: string): Promise<boolean | 'ok' | void> {}

  /** Press and hold. Defaults to a normal press. */
  async hold(i: Instance, id: string): Promise<boolean | 'ok' | void> {
    return this.press(i, id);
  }
}

// ── Keys ────────────────────────────────────────────────────────────────────

export class LastPlayedAction extends CompanionAction {
  override readonly manifestId = `${P}.now`;
  protected override live = true;

  override face(): KeyFace {
    if (!this.c.lib) return this.noLibrary('Last played');
    const t = this.c.lastPlayed;
    if (!t) return { label: 'Last played', title: 'No history yet', muted: true };
    const k = this.c.clock();
    if (k.phase === 'unknown' || k.phase === 'over') return trackFace('Last played', t);
    // Live: Rekordbox just logged this track, so it is (most likely) on air.
    return { ...trackFace('On air', t, k.progress, countdown(k.remainingSec)), accent: PHASE_COLOURS[k.phase] };
  }

  override async press() {
    await this.c.tick();
    return 'ok' as const;
  }
}

export class NextUpAction extends CompanionAction {
  override readonly manifestId = `${P}.next`;
  protected override live = true;

  override face(): KeyFace {
    if (!this.c.lib) return this.noLibrary('Next up');
    const n = this.c.next();
    return n ? { ...trackFace(n.label, n.track, n.progress), ...this.cueFrame() } : { label: 'Next up', title: 'Play a track or save a set in Claude', muted: true };
  }

  override async press() {
    if (this.c.active) return this.c.stepSet(+1);
    if (!this.c.suggestions.length) return false;
    this.c.suggestionIndex = (this.c.suggestionIndex + 1) % this.c.suggestions.length;
    this.c.emit();
  }
}

export class StepBackAction extends CompanionAction {
  override readonly manifestId = `${P}.prev`;

  override face(): KeyFace {
    const a = this.c.active;
    if (!a) return { label: 'Step back', title: 'No active set', muted: true };
    const cur = a.tracks[a.position];
    return cur ? { label: `Now · ${a.position + 1}/${a.tracks.length}`, title: cur.title, sub: cur.artist, camelot: cur.camelot } : { label: 'Step back', muted: true };
  }

  override async press() {
    return this.c.stepSet(-1);
  }
}

export class SetProgressAction extends CompanionAction {
  override readonly manifestId = `${P}.set`;

  override face(): KeyFace {
    const a = this.c.active;
    if (!a) return { label: 'Set', title: 'Ask Claude to build and save a set', muted: true };
    return { label: 'Set', big: `${a.position + 1}/${a.tracks.length}`, title: a.name, sub: `${this.c.setMinutesLeft()} min left`, progress: (a.position + 1) / a.tracks.length };
  }

  // Restarting a set mid-gig by accident would hurt, so it needs a hold.
  override async press() {
    return this.c.tick();
  }

  override async hold() {
    if (!this.c.active) return false;
    await this.c.loadSet(this.c.active.id, 0);
    return 'ok' as const;
  }
}

/** The best track to mix in next, by intent: best, energy up/down, same key, key boost. */
export class MixPickAction extends CompanionAction {
  override readonly manifestId = `${P}.mix`;

  picks(i: Instance): PublicTrack[] {
    const lib = this.c.lib;
    const lp = this.c.lastPlayed;
    if (!lib || !lp) return [];
    const poolIds = i.settings.playlistId ? lib.playlistTracks(i.settings.playlistId).map((t) => t.id) : undefined;
    return pickMix(lib, lp.id, i.settings.mode ?? 'best', { limit: 8, poolIds }).map((s) => s.track);
  }

  override face(i: Instance): KeyFace {
    const mode = i.settings.mode ?? 'best';
    if (!this.c.lib) return this.noLibrary('Mix');
    if (!this.c.lastPlayed) return { label: 'Mix', badge: mixModeLabel(mode, true), title: 'Play a track first', muted: true };
    const list = this.picks(i);
    if (!list.length) return { label: 'Mix', badge: mixModeLabel(mode, true), title: 'No match', sub: 'Try another mode', muted: true };
    const t = list[i.index % list.length]!;
    return trackFace(`Mix ${(i.index % list.length) + 1}/${list.length}`, t, undefined, mixModeLabel(mode, true));
  }

  override async press(i: Instance) {
    if (!this.picks(i).length) return false;
    i.index++;
  }

  /** Hold to switch mode. */
  override async hold(i: Instance, id: string) {
    i.settings = { ...i.settings, mode: nextMixMode(i.settings.mode ?? 'best') };
    i.index = 0;
    const a = this.actions.find((x) => x.id === id);
    await a?.setSettings(i.settings);
  }
}

/** Camelot wheel lit up around the last played key. */
export class KeyWheelAction extends CompanionAction {
  override readonly manifestId = `${P}.wheel`;

  override face(): string {
    return renderWheel(this.c.lastPlayed?.camelot ?? null, 'Key now');
  }

  override async press() {
    await this.c.tick();
  }
}

/** Stopwatch for your set. Tap to start/pause, hold to reset. */
export class SetTimerAction extends CompanionAction {
  override readonly manifestId = `${P}.timer`;
  private ticker: NodeJS.Timeout | null = null;

  override face(): KeyFace {
    const t = this.c.timer;
    const left = this.c.setMinutesLeft();
    return {
      label: t.running ? 'Set time' : t.elapsedMs() ? 'Paused' : 'Set timer',
      big: clock(t.elapsedMs()),
      title: left !== null ? `${left} min of set left` : t.elapsedMs() ? 'Hold to reset' : 'Tap to start',
      muted: !t.running && !t.elapsedMs(),
      progress: this.c.active ? (this.c.active.position + 1) / this.c.active.tracks.length : undefined,
    };
  }

  private sync(): void {
    if (this.c.timer.running && !this.ticker) {
      this.ticker = setInterval(() => this.redraw(), 1000);
    } else if (!this.c.timer.running && this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  override async press() {
    this.c.timer.toggle();
    this.sync();
    this.c.emit();
  }

  override async hold() {
    this.c.timer.reset();
    this.sync();
    this.c.emit();
    return 'ok' as const;
  }
}

/** Stats for tonight's history session. Tap to flip between views. */
export class SessionStatsAction extends CompanionAction {
  override readonly manifestId = `${P}.session`;

  override face(i: Instance): KeyFace {
    if (!this.c.lib) return this.noLibrary('Session');
    const s = this.c.session;
    if (!s) return { label: 'Session', title: 'No history yet', muted: true };
    const views: KeyFace[] = [
      { label: 'Played', big: String(s.played), title: `${s.minutes} min`, sub: s.name },
      { label: 'Avg BPM', big: s.avgBpm ? String(Math.round(s.avgBpm)) : '–', title: s.firstBpm ? `${Math.round(s.firstBpm)} → ${Math.round(s.lastBpm)}` : '', sub: 'start → now' },
      { label: 'In key', big: s.harmonicPct === null ? '–' : `${s.harmonicPct}%`, title: 'harmonic mixes', sub: s.topGenre ?? '' },
    ];
    return views[i.index % views.length]!;
  }

  override async press(i: Instance) {
    i.index++;
  }
}

/** Browse sets saved from Claude. Tap for the next one, hold to load it. */
export class SetPickerAction extends CompanionAction {
  override readonly manifestId = `${P}.sets`;

  override face(i: Instance): KeyFace {
    const sets = this.c.sets;
    if (!sets.length) return { label: 'Sets', title: 'Ask Claude to save a set', muted: true };
    const s = sets[i.index % sets.length]!;
    const live = this.c.active?.id === s.id;
    return { label: `Sets ${(i.index % sets.length) + 1}/${sets.length}`, badge: live ? 'LIVE' : 'hold', title: s.name, sub: `${s.trackCount} tracks` };
  }

  override async press(i: Instance) {
    if (!this.c.sets.length) return false;
    i.index++;
  }

  override async hold(i: Instance) {
    const s = this.c.sets[i.index % Math.max(1, this.c.sets.length)];
    if (!s) return false;
    return (await this.c.loadSet(s.id, 0)) ? ('ok' as const) : false;
  }
}

/**
 * Countdown to the end of the track on air, from Rekordbox's history. Turns
 * amber when a mix is coming up and flashes red when it is due.
 * Tap to refresh, hold to say "I just started this track" (re-sync).
 */
export class TrackClockAction extends CompanionAction {
  override readonly manifestId = `${P}.clock`;
  protected override live = true;

  override face(): KeyFace {
    if (!this.c.lib) return this.noLibrary('Track clock');
    const t = this.c.lastPlayed;
    const k = this.c.clock();
    if (!t || k.phase === 'unknown') return { label: 'Track clock', big: '–:––', title: t ? 'Hold when you start a track' : 'Waiting for a track', muted: true };
    if (k.phase === 'over') return { label: 'Track clock', big: '–:––', title: 'Play your next track', sub: 'or hold to re-sync', muted: true };
    const label = k.phase === 'due' ? 'Mix now' : k.phase === 'soon' ? 'Mix soon' : 'Track left';
    return {
      label,
      big: countdown(k.remainingSec),
      title: t.title,
      sub: `${clock(k.elapsedSec * 1000)} in · ${bpmText(t.bpm)} BPM`,
      progress: k.progress,
      accent: PHASE_COLOURS[k.phase],
      ...this.cueFrame(),
    };
  }

  override async press() {
    await this.c.tick();
  }

  override async hold() {
    if (!this.c.lastPlayed) return false;
    this.c.syncClock();
    return 'ok' as const;
  }
}

/** One press opens Claude with your favourite prompt, filled in with what is playing. */
export class AskClaudeAction extends CompanionAction {
  override readonly manifestId = `${P}.ask`;

  private template(i: Instance): { label: string; prompt: string } {
    const preset = ASK_PRESETS.find((p) => p.id === i.settings.preset) ?? ASK_PRESETS[0]!;
    const prompt = i.settings.prompt?.trim() || preset.prompt;
    const label = i.settings.label?.trim() || (i.settings.prompt?.trim() ? 'My prompt' : preset.label);
    return { label, prompt };
  }

  prompt(i: Instance): string {
    const a = this.c.active;
    const n = this.c.next();
    return fillPrompt(this.template(i).prompt, {
      last: this.c.lastPlayed,
      next: n ? n.track : null,
      set: a ? { name: a.name, position: a.position + 1, total: a.tracks.length, minutesLeft: this.c.setMinutesLeft() } : null,
    });
  }

  override face(i: Instance): KeyFace {
    const t = this.template(i);
    return { label: 'Ask Claude', title: t.label, sub: this.c.lastPlayed ? `about ${this.c.lastPlayed.title}` : 'tap to ask', accent: '#d97757', badge: '✦' };
  }

  override async press(i: Instance) {
    await streamDeck.system.openUrl(askUrl(this.prompt(i), i.settings.target ?? 'app'));
    return 'ok' as const;
  }
}

// ── Dials (Stream Deck +) ───────────────────────────────────────────────────

abstract class DialBase extends CompanionAction {
  override onDialRotate(ev: DialRotateEvent<ActionSettings>): Promise<void> | void {
    return this.rotate(this.get(ev.action.id), ev.payload.ticks, ev.action.id);
  }

  override async onDialDown(ev: DialDownEvent<ActionSettings>): Promise<void> {
    await this.push(this.get(ev.action.id), ev.action.id);
    this.redraw(ev.action.id);
  }

  override async onTouchTap(ev: TouchTapEvent<ActionSettings>): Promise<void> {
    await this.touch(this.get(ev.action.id), ev.payload.hold, ev.action.id);
    this.redraw(ev.action.id);
  }

  abstract rotate(i: Instance, ticks: number, id: string): Promise<void> | void;
  async push(_i: Instance, _id: string): Promise<void> {}
  async touch(i: Instance, _hold: boolean, id: string): Promise<void> {
    return this.push(i, id);
  }
}

/** Turn to scroll mix picks, push to change mode, tap to jump back to the top. */
export class MixDialAction extends DialBase {
  override readonly manifestId = `${P}.dial-mix`;

  private picks(i: Instance): PublicTrack[] {
    const lib = this.c.lib;
    const lp = this.c.lastPlayed;
    if (!lib || !lp) return [];
    const poolIds = i.settings.playlistId ? lib.playlistTracks(i.settings.playlistId).map((t) => t.id) : undefined;
    return pickMix(lib, lp.id, i.settings.mode ?? 'best', { limit: 20, poolIds }).map((s) => s.track);
  }

  override strip(i: Instance): StripFace {
    const mode = mixModeLabel(i.settings.mode ?? 'best');
    if (!this.c.lib) return { label: 'Mix', title: shortError(this.c), muted: true };
    if (!this.c.lastPlayed) return { label: `Mix · ${mode}`, title: 'Play a track first', muted: true };
    const list = this.picks(i);
    if (!list.length) return { label: `Mix · ${mode}`, title: 'No match', sub: 'Push to change mode', muted: true };
    i.index = Math.min(i.index, list.length - 1);
    return trackStrip(`Mix · ${mode}`, list[i.index]!, `${i.index + 1}/${list.length}`, (i.index + 1) / list.length);
  }

  override rotate(i: Instance, ticks: number, id: string): void {
    i.index = Math.max(0, i.index + ticks);
    this.redraw(id);
  }

  override async push(i: Instance, id: string): Promise<void> {
    i.settings = { ...i.settings, mode: nextMixMode(i.settings.mode ?? 'best') };
    i.index = 0;
    await this.actions.find((x) => x.id === id)?.setSettings(i.settings);
  }

  override async touch(i: Instance): Promise<void> {
    i.index = 0;
  }
}

/** Turn to step through the active set; push to sync to what you last played; long-touch to restart. */
export class SetDialAction extends DialBase {
  override readonly manifestId = `${P}.dial-set`;
  private pending = 0;
  private flush: NodeJS.Timeout | null = null;

  override strip(): StripFace {
    const a = this.c.active;
    if (!a) return { label: 'Set', title: 'No active set', sub: 'Save one from Claude', muted: true };
    const i = Math.min(a.tracks.length - 1, Math.max(0, a.position + this.pending));
    const t = a.tracks[i]!;
    return trackStrip(i === a.position ? 'Set · now' : `Set · ${i > a.position ? 'ahead' : 'back'}`, t, `${i + 1}/${a.tracks.length}`, (i + 1) / a.tracks.length);
  }

  // Fast spins are batched into one file write.
  override rotate(_i: Instance, ticks: number): void {
    if (!this.c.active) return;
    this.pending += ticks;
    this.redraw();
    if (this.flush) clearTimeout(this.flush);
    this.flush = setTimeout(() => {
      const d = this.pending;
      this.flush = null;
      void this.c.stepSet(d).finally(() => {
        this.pending = 0;
        this.redraw();
      });
    }, 250);
  }

  override async push(): Promise<void> {
    const a = this.c.active;
    const lp = this.c.lastPlayed;
    if (!a || !lp) return;
    const j = a.tracks.findIndex((t) => t.id === lp.id);
    if (j >= 0) await this.c.loadSet(a.id, j);
  }

  override async touch(i: Instance, hold: boolean): Promise<void> {
    if (hold && this.c.active) await this.c.loadSet(this.c.active.id, 0);
    else await this.push();
  }
}

/** Turn to dial in a BPM; push to lock to keys that mix with the last played track; tap to cycle results. */
export class BpmDialAction extends DialBase {
  override readonly manifestId = `${P}.dial-bpm`;

  private target(i: Instance): number {
    return i.settings.bpm ?? Math.round(this.c.lastPlayed?.bpm || 124);
  }

  private results(i: Instance): { total: number; tracks: PublicTrack[] } {
    const lib = this.c.lib;
    if (!lib) return { total: 0, tracks: [] };
    const bpm = this.target(i);
    const key = i.settings.keyLock ? this.c.lastPlayed?.key : undefined;
    return lib.search({ bpmMin: bpm * 0.97, bpmMax: bpm * 1.03, compatibleWithKey: key || undefined, sort: 'rating', descending: true, limit: 20, playlistId: i.settings.playlistId || undefined });
  }

  override strip(i: Instance): StripFace {
    if (!this.c.lib) return { label: 'BPM', title: shortError(this.c), muted: true };
    const bpm = this.target(i);
    const r = this.results(i);
    const label = `${bpm} BPM${i.settings.keyLock ? ' · in key' : ''}`;
    if (!r.tracks.length) return { label, title: 'No tracks', sub: i.settings.keyLock ? 'Push to unlock key' : 'Turn to change BPM', muted: true };
    const t = r.tracks[i.index % r.tracks.length]!;
    return trackStrip(label, t, `${(i.index % r.tracks.length) + 1}/${r.total}`);
  }

  override async rotate(i: Instance, ticks: number, id: string): Promise<void> {
    i.settings = { ...i.settings, bpm: Math.min(200, Math.max(60, this.target(i) + ticks)) };
    i.index = 0;
    this.redraw(id);
    await this.actions.find((x) => x.id === id)?.setSettings(i.settings);
  }

  override async push(i: Instance, id: string): Promise<void> {
    i.settings = { ...i.settings, keyLock: !i.settings.keyLock };
    i.index = 0;
    await this.actions.find((x) => x.id === id)?.setSettings(i.settings);
  }

  override async touch(i: Instance, hold: boolean, id: string): Promise<void> {
    if (hold) {
      // Long touch: snap back to the last played BPM
      i.settings = { ...i.settings, bpm: undefined };
      i.index = 0;
      await this.actions.find((x) => x.id === id)?.setSettings(i.settings);
    } else i.index++;
  }
}

/**
 * Stream Deck +: your whole active set on the touch strip as energy bars.
 * Turn to move the cursor, push to jump the set to the cursor, tap to snap
 * the cursor back to now. The "now" marker turns amber/red as a mix comes due.
 */
export class TimelineDialAction extends DialBase {
  override readonly manifestId = `${P}.dial-timeline`;
  protected override live = true;

  private bars(): Array<{ height: number; camelot: string | null }> {
    const a = this.c.active;
    if (!a) return [];
    return a.tracks.map((t) => {
      const full = this.c.lib?.track(t.id);
      const level = full ? estimateEnergy(full).level : t.bpm ? Math.min(10, Math.max(1, 1 + (t.bpm - 80) / 10)) : 5;
      return { height: level / 10, camelot: t.camelot };
    });
  }

  override strip(i: Instance): StripFace | string {
    const a = this.c.active;
    if (!a || !a.tracks.length) return { label: 'Timeline', title: 'No active set', sub: 'Save one from Claude', muted: true };
    const cursor = Math.min(a.tracks.length - 1, Math.max(0, a.position + i.index));
    const t = a.tracks[cursor]!;
    const lp = this.c.lastPlayed;
    const k = this.c.clock();
    const onAir = lp && a.tracks[a.position]?.id === lp.id && k.phase !== 'unknown' && k.phase !== 'over';
    const left = this.c.setMinutesLeft();
    const due = onAir && (k.phase === 'soon' || k.phase === 'due');
    return renderTimeline({
      label: cursor === a.position ? (due ? `Mix ${countdown(k.remainingSec)}` : `${a.name}`) : `${cursor > a.position ? '+' : ''}${cursor - a.position} · push to jump`,
      index: `${cursor + 1}/${a.tracks.length}`,
      bars: this.bars(),
      current: a.position,
      cursor,
      trackProgress: onAir ? k.progress : undefined,
      title: t.title,
      sub: `${bpmText(t.bpm)} BPM${t.camelot ? ` · ${t.camelot}` : ''}${left !== null ? ` · ${left} min left` : ''}`,
      nowColour: due && !(k.phase === 'due' && !this.c.pulse()) ? PHASE_COLOURS[k.phase] : '#ffffff',
    });
  }

  override rotate(i: Instance, ticks: number, id: string): void {
    const a = this.c.active;
    if (!a) return;
    i.index = Math.min(a.tracks.length - 1 - a.position, Math.max(-a.position, i.index + ticks));
    this.redraw(id);
  }

  override async push(i: Instance): Promise<void> {
    const a = this.c.active;
    if (!a || !i.index) return;
    const to = Math.min(a.tracks.length - 1, Math.max(0, a.position + i.index));
    i.index = 0;
    await this.c.loadSet(a.id, to);
  }

  override async touch(i: Instance): Promise<void> {
    i.index = 0;
  }
}

export function registerAll(c: Companion): void {
  for (const A of [LastPlayedAction, NextUpAction, StepBackAction, SetProgressAction, MixPickAction, KeyWheelAction, SetTimerAction, SessionStatsAction, SetPickerAction, TrackClockAction, AskClaudeAction, MixDialAction, SetDialAction, BpmDialAction, TimelineDialAction]) {
    streamDeck.actions.registerAction(new A(c));
  }
}

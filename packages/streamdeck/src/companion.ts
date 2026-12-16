/**
 * Shared state behind every key and dial: the library, the active set, the
 * last played track, session stats and a set timer. Polls cheaply (the library
 * only reloads when Rekordbox saves) and tells actions when to redraw.
 */
import { explainError, harmonicMove, parseKey, RekordboxLibrary, SharedStore, type PublicTrack, type SavedSet, type SetTrack, type Suggestion, toPublic, type UpdateInfo } from '@rekordbox-companion/core';
import { k } from './i18n.js';

export type MixMode = 'best' | 'up' | 'down' | 'same' | 'boost';

/** Mix modes; labels are looked up in the Stream Deck app's language. */
export const MIX_MODES: ReadonlyArray<{ readonly id: MixMode; readonly label: string; readonly short: string }> = (['best', 'up', 'down', 'same', 'boost'] as const).map((id) => ({
  id,
  get label() {
    return k(`mode.${id}`);
  },
  get short() {
    return k(`short.${id}`);
  },
}));

export function mixModeLabel(m: MixMode, short = false): string {
  const x = MIX_MODES.find((y) => y.id === m) ?? MIX_MODES[0]!;
  return short ? x.short : x.label;
}

export function nextMixMode(m: MixMode): MixMode {
  const i = MIX_MODES.findIndex((y) => y.id === m);
  return MIX_MODES[(i + 1) % MIX_MODES.length]!.id;
}

/** Picks tracks that mix after `fromId`, filtered by DJ intent. */
export function pickMix(lib: RekordboxLibrary, fromId: string, mode: MixMode, opts: { limit?: number; poolIds?: string[]; excludeIds?: string[] } = {}): Suggestion[] {
  const limit = opts.limit ?? 8;
  const pool = opts.poolIds ? opts.poolIds.map((id) => lib.track(id)).filter((t): t is NonNullable<typeof t> => !!t) : undefined;
  const from = lib.track(fromId);
  if (!from) return [];
  const energy = mode === 'up' ? 'up' : mode === 'down' ? 'down' : undefined;
  const wide = lib.suggestNext(fromId, { limit: 100, energy, pool, excludeIds: opts.excludeIds });
  const keep = (s: Suggestion): boolean => {
    switch (mode) {
      case 'up': return s.track.bpm >= from.bpm - 0.05 && s.keyMove !== 'diagonal';
      case 'down': return s.track.bpm <= from.bpm + 0.05;
      case 'same': return s.keyMove === 'same' || s.keyMove === 'relative';
      case 'boost': return s.keyMove === 'energy-boost';
      default: return true;
    }
  };
  return wide.filter(keep).slice(0, limit);
}

export function isHarmonic(a: { camelot: string | null }, b: { camelot: string | null }): boolean {
  const m = harmonicMove(parseKey(a.camelot), parseKey(b.camelot));
  return m !== null && m !== 'clash';
}

export interface SessionStats {
  name: string;
  date: string | null;
  played: number;
  minutes: number;
  avgBpm: number;
  firstBpm: number;
  lastBpm: number;
  /** Most played genre this session */
  topGenre: string | null;
  /** Number of key moves that were harmonic */
  harmonicPct: number | null;
}

export function sessionStats(name: string, date: string | null, tracks: PublicTrack[], harmonic: (a: PublicTrack, b: PublicTrack) => boolean): SessionStats {
  const bpms = tracks.map((t) => t.bpm).filter((b) => b > 0);
  const genres = new Map<string, number>();
  for (const t of tracks) if (t.genre) genres.set(t.genre, (genres.get(t.genre) ?? 0) + 1);
  let moves = 0;
  let good = 0;
  for (let i = 1; i < tracks.length; i++) {
    if (!tracks[i - 1]!.camelot || !tracks[i]!.camelot) continue;
    moves++;
    if (harmonic(tracks[i - 1]!, tracks[i]!)) good++;
  }
  return {
    name,
    date,
    played: tracks.length,
    minutes: Math.round(tracks.reduce((s, t) => s + t.durationSec, 0) / 60),
    avgBpm: bpms.length ? Math.round((bpms.reduce((a, b) => a + b, 0) / bpms.length) * 10) / 10 : 0,
    firstBpm: bpms[0] ?? 0,
    lastBpm: bpms[bpms.length - 1] ?? 0,
    topGenre: [...genres.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    harmonicPct: moves ? Math.round((good / moves) * 100) : null,
  };
}

/** A stopwatch that survives pauses. */
export class SetTimer {
  private startedAt: number | null = null;
  private banked = 0;

  constructor(private now: () => number = Date.now) {}

  get running(): boolean {
    return this.startedAt !== null;
  }

  elapsedMs(): number {
    return this.banked + (this.startedAt !== null ? this.now() - this.startedAt : 0);
  }

  toggle(): void {
    if (this.startedAt === null) this.startedAt = this.now();
    else {
      this.banked += this.now() - this.startedAt;
      this.startedAt = null;
    }
  }

  reset(): void {
    this.startedAt = null;
    this.banked = 0;
  }
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export type GlobalSettings = {
  libraryPath?: string;
  /** Move the active set forward automatically when you play its next track */
  autoFollow?: boolean;
  /** Once a day, check GitHub for a newer release (default on) */
  updateCheck?: boolean;
};

export type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void };

export class Companion {
  lib: RekordboxLibrary | null = null;
  error: string | null = null;
  errorFix: string | null = null;
  errorCode: string | null = null;
  store: SharedStore;
  active: (SavedSet & { position: number }) | null = null;
  lastPlayed: PublicTrack | null = null;
  session: SessionStats | null = null;
  sessionTrackIds: string[] = [];
  suggestions: PublicTrack[] = [];
  suggestionIndex = 0;
  sets: Array<{ id: string; name: string; createdAt: string; trackCount: number }> = [];
  timer = new SetTimer();
  autoFollow = true;
  updateCheck = true;
  /** Newer release, when the update check found one */
  update: UpdateInfo | null = null;
  private updateChecker: (() => Promise<UpdateInfo | null>) | null = null;
  /** Bumped every time something visible may have changed */
  version = 0;
  private libraryPath: string | null = null;
  private opening: Promise<void> | null = null;
  private poll: NodeJS.Timeout | null = null;
  private listeners = new Set<() => void>();
  private ticking: Promise<void> | null = null;

  constructor(private log: Logger, store?: SharedStore, private pollMs = 3000) {
    this.store = store ?? new SharedStore();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /** Installs the update check; it runs now and whenever `checkUpdate()` is called. */
  setUpdateChecker(fn: (() => Promise<UpdateInfo | null>) | null): void {
    this.updateChecker = fn;
    void this.checkUpdate();
  }

  async checkUpdate(): Promise<void> {
    if (!this.updateCheck || !this.updateChecker) {
      this.update = null;
      return;
    }
    try {
      const info = await this.updateChecker();
      this.update = info?.available ? info : null;
    } catch {
      this.update = null;
    }
  }

  applySettings(s: GlobalSettings): Promise<void> {
    this.autoFollow = s.autoFollow !== false;
    const wasChecking = this.updateCheck;
    this.updateCheck = s.updateCheck !== false;
    if (!this.updateCheck) this.update = null;
    else if (!wasChecking) void this.checkUpdate();
    const path = (s.libraryPath ?? '').trim() || null;
    if (path === this.libraryPath && (this.lib || this.opening)) return this.tick();
    this.libraryPath = path;
    this.lib?.close();
    this.lib = null;
    return this.tick();
  }

  start(): void {
    if (this.poll) return;
    void this.tick();
    this.poll = setInterval(() => void this.tick(), this.pollMs);
    this.poll.unref?.();
  }

  stop(): void {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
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
          this.log.info(`Loaded ${lib.size} tracks from ${lib.location.dbPath}`);
        })
        .catch((e: Error) => {
          const problem = explainError(e);
          this.error = problem.title;
          this.errorFix = problem.fix || null;
          this.errorCode = problem.code;
          this.log.warn(`Library not loaded: ${e.message}`);
        })
        .finally(() => {
          this.opening = null;
        });
    }
    await this.opening;
  }

  /** Re-reads everything. Concurrent calls share one run. */
  tick(): Promise<void> {
    if (!this.ticking) {
      this.ticking = this.doTick().finally(() => {
        this.ticking = null;
      });
    }
    return this.ticking;
  }

  private async doTick(): Promise<void> {
    try {
      await this.ensureLibrary();
      const [a, sets] = await Promise.all([this.store.getActive(), this.store.listSets()]);
      this.sets = sets;
      this.active = a ? { ...a.set, position: a.position } : null;
      const lp = this.lib?.lastPlayed();
      const changed = (lp?.track.id ?? null) !== (this.lastPlayed?.id ?? null);
      this.lastPlayed = lp ? toPublic(lp.track) : null;
      if (lp && this.lib) {
        const tracks = this.lib.historyTracks(lp.session.id).map(toPublic);
        const ids = tracks.map((t) => t.id);
        if (changed || ids.join() !== this.sessionTrackIds.join()) {
          this.sessionTrackIds = ids;
          this.session = sessionStats(lp.session.name, lp.session.date, tracks, isHarmonic);
        }
      } else {
        this.session = null;
        this.sessionTrackIds = [];
      }
      if (changed && this.lastPlayed && this.active && this.autoFollow) await this.follow(this.lastPlayed.id);
      if (changed || !this.suggestions.length) {
        this.suggestions = this.lastPlayed && this.lib ? pickMix(this.lib, this.lastPlayed.id, 'best', { limit: 8 }).map((s) => s.track) : [];
        this.suggestionIndex = 0;
      }
    } catch (e) {
      this.log.error(`tick failed: ${(e as Error).message}`);
    }
    this.emit();
  }

  /** If `trackId` is later in the active set, jump there (you played it). */
  private async follow(trackId: string): Promise<void> {
    const a = this.active!;
    const j = a.tracks.findIndex((t, i) => i > a.position && t.id === trackId);
    if (j < 0) return;
    await this.store.setActive(a.id, j);
    this.active = { ...a, position: j };
    this.log.info(`Auto-follow: set moved to ${j + 1}/${a.tracks.length}`);
  }

  async stepSet(delta: number): Promise<boolean> {
    if (!this.active) return false;
    await this.store.step(delta);
    await this.tick();
    return true;
  }

  async loadSet(id: string, position = 0): Promise<boolean> {
    if (!(await this.store.getSet(id))) return false;
    await this.store.setActive(id, position);
    await this.tick();
    return true;
  }

  /** What the Next Up key should show. */
  next(): { track: SetTrack | PublicTrack; label: string; progress?: number } | null {
    if (this.active && this.active.tracks.length) {
      const i = Math.min(this.active.position + 1, this.active.tracks.length - 1);
      const done = this.active.position >= this.active.tracks.length - 1;
      return {
        track: this.active.tracks[i]!,
        label: done ? k('setDone') : k('nextPos', { pos: `${i + 1}/${this.active.tracks.length}` }),
        progress: (this.active.position + 1) / this.active.tracks.length,
      };
    }
    const s = this.suggestions[this.suggestionIndex];
    return s ? { track: s, label: k('mixNext', { pos: `${this.suggestionIndex + 1}/${this.suggestions.length}` }) } : null;
  }

  /** Minutes left in the active set from the current track. */
  setMinutesLeft(): number | null {
    const a = this.active;
    if (!a) return null;
    return Math.round(a.tracks.slice(a.position).reduce((s, t) => s + t.durationSec, 0) / 60);
  }

  playlists(): Array<{ id: string; name: string; trackCount: number }> {
    return (this.lib?.playlistList() ?? []).filter((p) => p.kind !== 'folder').map((p) => ({ id: p.id, name: p.name, trackCount: p.trackCount }));
  }

  status(): Record<string, unknown> {
    return {
      connected: !!this.lib,
      tracks: this.lib?.size ?? 0,
      path: this.lib?.location.dbPath ?? null,
      error: this.error,
      fix: this.errorFix,
      autoFollow: this.autoFollow,
      updateCheck: this.updateCheck,
      update: this.update ? { latest: this.update.latest, current: this.update.current, url: this.update.url } : null,
      activeSet: this.active ? { name: this.active.name, position: this.active.position + 1, total: this.active.tracks.length } : null,
      lastPlayed: this.lastPlayed ? `${this.lastPlayed.artist} – ${this.lastPlayed.title}` : null,
      sets: this.sets,
      playlists: this.playlists(),
      mixModes: MIX_MODES.map((m) => ({ id: m.id, label: m.label, short: m.short })),
    };
  }
}

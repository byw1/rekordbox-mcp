/**
 * Live "now playing" estimates and transition cues.
 *
 * Rekordbox has no public now-playing feed, but it writes each track to its
 * history once the track has played for its "Playback time" preference
 * (30 seconds by default). So when a new history row appears we know roughly
 * when the track started: the row's timestamp minus that lag. From there the
 * track's length tells us how long is left, which is all a "mix now" cue needs.
 *
 * Everything here is pure so it can be tested without a clock.
 */

export type ClockPhase = 'unknown' | 'playing' | 'soon' | 'due' | 'over';

export interface CueSettings {
  /** Seconds Rekordbox waits before logging a track to history (its "Playback time" preference). */
  historyLagSec: number;
  /** Turn amber this many seconds before the track ends. */
  warnSec: number;
  /** Turn red and flash this many seconds before the track ends. */
  dueSec: number;
  /** Flash keys when a mix is due. */
  flash: boolean;
}

export const DEFAULT_CUES: CueSettings = { historyLagSec: 30, warnSec: 60, dueSec: 20, flash: true };

/** Clamps user-entered cue settings to sensible values. */
export function cueSettings(s: Partial<Record<keyof CueSettings, unknown>> = {}): CueSettings {
  const n = (v: unknown, def: number, lo: number, hi: number): number => {
    const x = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : def;
  };
  const warnSec = n(s.warnSec, DEFAULT_CUES.warnSec, 5, 600);
  return {
    historyLagSec: n(s.historyLagSec, DEFAULT_CUES.historyLagSec, 0, 600),
    warnSec,
    dueSec: Math.min(warnSec, n(s.dueSec, DEFAULT_CUES.dueSec, 0, 600)),
    flash: s.flash !== false,
  };
}

export interface TrackClock {
  phase: ClockPhase;
  /** Seconds since the track started (estimate) */
  elapsedSec: number;
  /** Seconds until the track ends; negative once it has ended */
  remainingSec: number;
  /** 0–1 through the track */
  progress: number;
}

/**
 * Where we are in the current track.
 * @param startedAt when the track started (ms), or null if unknown
 */
export function trackClock(startedAt: number | null, durationSec: number, now: number, cues: CueSettings = DEFAULT_CUES): TrackClock {
  if (startedAt === null || !(durationSec > 0)) return { phase: 'unknown', elapsedSec: 0, remainingSec: 0, progress: 0 };
  const elapsedSec = Math.max(0, (now - startedAt) / 1000);
  const remainingSec = durationSec - elapsedSec;
  // A little grace after the end: DJs often let the outro ride while mixing.
  const phase: ClockPhase = remainingSec < -90 ? 'over' : remainingSec <= cues.dueSec ? 'due' : remainingSec <= cues.warnSec ? 'soon' : 'playing';
  return { phase, elapsedSec, remainingSec, progress: Math.min(1, elapsedSec / durationSec) };
}

/** Countdown text like "-1:24", or "+0:12" once the track has run out. */
export function countdown(remainingSec: number): string {
  const s = Math.round(Math.abs(remainingSec));
  return `${remainingSec < 0 && s ? '+' : '-'}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Colours for each phase, used on keys and the touch strip. */
export const PHASE_COLOURS: Record<ClockPhase, string> = {
  unknown: '#5a5e66',
  playing: '#2fbf71',
  soon: '#f5a524',
  due: '#e5484d',
  over: '#5a5e66',
};

/**
 * Tracks when the current track started. Prefers Rekordbox's own history
 * timestamp; falls back to when we first noticed the track; and lets the DJ
 * override it with a press ("I just started this one").
 */
export class NowPlaying {
  trackId: string | null = null;
  private loggedAt: number | null = null;
  private seenAt: number | null = null;
  private manualAt: number | null = null;

  /**
   * Call on every library poll.
   * @param loggedAt when Rekordbox logged the track to history (ms), if known
   * @param initial true on the first poll after start-up, when we did not see the track arrive
   */
  update(trackId: string | null, loggedAt: number | null, now: number, initial = false): boolean {
    if (trackId === this.trackId) {
      if (loggedAt !== null) this.loggedAt = loggedAt;
      return false;
    }
    this.trackId = trackId;
    this.loggedAt = loggedAt;
    this.seenAt = initial ? null : now;
    this.manualAt = null;
    return true;
  }

  /** The DJ says the current track started right now. */
  syncNow(now: number): void {
    this.manualAt = now;
  }

  startedAt(lagSec: number): number | null {
    if (this.manualAt !== null) return this.manualAt;
    const logged = this.loggedAt ?? this.seenAt;
    return logged === null ? null : logged - lagSec * 1000;
  }
}

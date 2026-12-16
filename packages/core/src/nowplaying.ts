/**
 * Live "now playing" for Claude.
 *
 * Rekordbox has no public now-playing feed, but it writes each track to its
 * play history once it has played for its "Playback time" preference (30 s
 * by default). The newest history row, its timestamp and the track length
 * give a good estimate of what is on and how long is left, which is what a
 * mid-set "what next?" needs. The library reloads itself when Rekordbox
 * saves, so this stays current during a gig.
 */
import { DjBrain, scoreTransition } from './dj.js';
import { toPublic, type HistorySession, type PublicTrack, type RekordboxLibrary, type Track } from './library.js';
import type { SharedStore, SetTrack } from './shared.js';

export type LivePhase = 'idle' | 'playing' | 'mix-soon' | 'mix-now' | 'over';

export interface NowPlaying {
  phase: LivePhase;
  track: PublicTrack | null;
  session: HistorySession | null;
  /** When the track started (estimate, ISO) */
  startedAt: string | null;
  elapsedSec: number | null;
  remainingSec: number | null;
  /** Earlier tracks of tonight's session, most recent first */
  earlier: PublicTrack[];
  /** Next tracks from the active saved set, when the current track is in it */
  fromSet: { name: string; next: SetTrack[] } | null;
  suggestions: Array<{ track: PublicTrack; why: string; score: number }>;
  /** One short sentence, good for voice or a glance */
  say: string;
}

export interface NowPlayingOptions {
  now?: number;
  /** Rekordbox's "Playback time" preference: seconds before a track is logged (default 30) */
  historyLagSec?: number;
  /** Seconds left at which a mix is "soon" / "now" (defaults 60 / 20) */
  warnSec?: number;
  dueSec?: number;
  suggestions?: number;
  store?: SharedStore;
}

function mmss(sec: number): string {
  const s = Math.round(Math.abs(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function label(t: { artist: string; title: string }): string {
  return t.artist ? `${t.artist} – ${t.title}` : t.title;
}

/** What is playing now (best estimate), with suggestions for what to play next. */
export async function nowPlaying(lib: RekordboxLibrary, opts: NowPlayingOptions = {}): Promise<NowPlaying> {
  await lib.refresh().catch(() => false);
  const now = opts.now ?? Date.now();
  const lag = (opts.historyLagSec ?? 30) * 1000;
  const warn = opts.warnSec ?? 60;
  const due = opts.dueSec ?? 20;
  const last = lib.lastPlayed();
  const idle = (say: string): NowPlaying => ({ phase: 'idle', track: null, session: null, startedAt: null, elapsedSec: null, remainingSec: null, earlier: [], fromSet: null, suggestions: [], say });
  if (!last) return idle('Nothing in your Rekordbox history yet. Start playing (tracks show up after about 30 seconds).');
  const loggedAt = lib.lastPlayedAt();
  const t = last.track;
  const startedAt = loggedAt !== null ? loggedAt - lag : null;
  const elapsed = startedAt !== null ? Math.max(0, (now - startedAt) / 1000) : null;
  const remaining = elapsed !== null && t.durationSec > 0 ? t.durationSec - elapsed : null;
  // More than 10 minutes past the end of the last logged track: the set is over (or paused).
  const stale = remaining !== null && remaining < -600;
  const phase: LivePhase = remaining === null ? 'playing' : stale ? 'over' : remaining <= due ? 'mix-now' : remaining <= warn ? 'mix-soon' : 'playing';

  const sessionTracks = lib.historyTracks(last.session.id);
  const played = new Set(sessionTracks.map((x) => x.id));
  const earlier = sessionTracks.slice(0, -1).reverse().slice(0, 5).map(toPublic);

  let fromSet: NowPlaying['fromSet'] = null;
  const active = await opts.store?.getActive().catch(() => null);
  if (active) {
    const idx = active.set.tracks.findIndex((x) => x.id === t.id);
    if (idx >= 0) fromSet = { name: active.set.name, next: active.set.tracks.slice(idx + 1, idx + 4) };
  }

  const brain = DjBrain.for(lib);
  const pool = lib.suggestNext(t.id, { limit: 60, excludeIds: [...played] });
  const scored = pool
    .map((s) => {
      const cand = lib.track(s.track.id) as Track;
      const tr = scoreTransition(brain, t, cand);
      return { track: s.track, score: tr ? Math.round(tr.score * 1000) / 1000 : s.score, why: tr ? tr.reasons.join(', ') : s.reason };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.suggestions ?? 5);

  const timing = remaining === null ? '' : remaining >= 0 ? `, ${mmss(remaining)} left` : `, ${mmss(remaining)} past the end`;
  const nextName = fromSet?.next[0] ? label(fromSet.next[0]) : scored[0] ? label(scored[0].track) : null;
  const say = stale
    ? `Last played: ${label(t)} (${last.session.name}). Nothing is playing now.`
    : `Now playing ${label(t)}${timing}.${nextName ? ` Next: ${nextName}.` : ''}`;

  return {
    phase,
    track: toPublic(t),
    session: last.session,
    startedAt: startedAt !== null ? new Date(startedAt).toISOString() : null,
    elapsedSec: elapsed !== null ? Math.round(elapsed) : null,
    remainingSec: remaining !== null ? Math.round(remaining) : null,
    earlier,
    fromSet,
    suggestions: stale ? [] : scored,
    say,
  };
}

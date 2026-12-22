/**
 * Tracklists with start times, written the way each site wants them pasted:
 * YouTube chapters, Mixcloud and 1001Tracklists.
 */
import { PLAYED_FRACTION } from './dj.js';

export interface TracklistSource {
  title: string;
  artist: string;
  label?: string;
  durationSec: number;
}

export interface TracklistEntry {
  title: string;
  artist: string;
  label: string;
  startSec: number;
  /** Shown as "ID - ID": an unreleased or secret track */
  hidden: boolean;
}

export interface Tracklist {
  entries: TracklistEntry[];
  /**
   * Where the times come from: "history" (when Rekordbox logged each track),
   * "scaled" (track lengths fitted to the recording) or "estimate" (track lengths only)
   */
  timing: 'history' | 'scaled' | 'estimate';
  warnings: string[];
}

export interface TracklistOptions {
  /** When each track was logged (ms), from RekordboxLibrary.historyPlayTimes */
  playTimes?: ReadonlyArray<number | null>;
  /** Length of the recording */
  recordingSec?: number;
  /** Recording started this long before the first track */
  offsetSec?: number;
  /** Positions (1 = first) to show as "ID - ID" */
  hide?: readonly number[];
}

export type TracklistFormat = 'youtube' | 'mixcloud' | '1001tracklists';
export const TRACKLIST_FORMATS: readonly TracklistFormat[] = ['youtube', 'mixcloud', '1001tracklists'];

/** YouTube ignores chapters shorter than this, and the whole list with them. */
const MIN_CHAPTER_SEC = 10;
const YOUTUBE_MAX_CHARS = 5000;

/**
 * Start times from the history log, or null when they can't be real play
 * times: missing, out of order, all the same (imported from a USB stick), or
 * with a long break in the middle.
 */
export function startsFromHistory(times: ReadonlyArray<number | null> | undefined, count: number): number[] | null {
  if (!times || times.length !== count || count < 2 || times.some((t) => t === null)) return null;
  const secs = (times as number[]).map((t) => Math.round((t - times[0]!) / 1000));
  const gaps = secs.slice(1).map((s, i) => s - secs[i]!);
  if (gaps.some((g) => g < MIN_CHAPTER_SEC || g > 30 * 60)) return null;
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]!;
  return median >= 40 ? secs : null;
}

export function buildTracklist(tracks: readonly TracklistSource[], opts: TracklistOptions = {}): Tracklist {
  const warnings: string[] = [];
  const hide = new Set(opts.hide ?? []);
  const offset = Math.max(0, opts.offsetSec ?? 0);
  const logged = startsFromHistory(opts.playTimes, tracks.length);
  let timing: Tracklist['timing'] = 'history';
  let starts: number[];
  if (logged) starts = logged;
  else {
    const played = tracks.map((t) => (t.durationSec > 0 ? t.durationSec : 300) * PLAYED_FRACTION);
    const total = played.reduce((a, b) => a + b, 0);
    const room = (opts.recordingSec ?? 0) - offset;
    const scale = room > 0 && total > 0 ? room / total : 1;
    timing = room > 0 ? 'scaled' : 'estimate';
    let at = 0;
    starts = played.map((p) => {
      const s = at;
      at += p * scale;
      return Math.round(s);
    });
    warnings.push(
      timing === 'scaled'
        ? 'Start times are estimated from track lengths, fitted to your recording. Check a few against the recording before posting.'
        : 'Start times are estimated from track lengths. Give the length of your recording for a closer fit, and check a few before posting.',
    );
  }
  let prev = -MIN_CHAPTER_SEC;
  const entries = tracks.map((t, i) => {
    // Lists always start at 0:00, whatever plays before the first track.
    const startSec = Math.max(prev + MIN_CHAPTER_SEC, i === 0 ? 0 : starts[i]! + offset);
    prev = startSec;
    return { title: oneLine(t.title), artist: oneLine(t.artist), label: oneLine(t.label ?? ''), startSec, hidden: hide.has(i + 1) };
  });
  const last = entries[entries.length - 1];
  if (opts.recordingSec && last && last.startSec >= opts.recordingSec) warnings.push('The last track would start after the recording ends. Check the recording length, or use only the tracks that are on it.');
  return { entries, timing, warnings };
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** "(Original Mix)" says nothing on a tracklist. Remixes and edits stay. */
function cleanTitle(s: string): string {
  return s.trim().replace(/[([]original( mix)?[)\]]$/i, '').trim() || s;
}

/** 0:00, 59:59, 1:02:03 */
export function clockTime(sec: number, style: 'short' | 'padded' | 'full' = 'short'): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  if (style === 'full') return `${two(h)}:${two(m)}:${two(s % 60)}`;
  if (h) return `${h}:${two(m)}:${two(s % 60)}`;
  return `${style === 'padded' ? two(m) : m}:${two(s % 60)}`;
}

/** "1:02:30", "62:30" or "62m" / "1h 2m" → seconds. Null when it isn't a length. */
export function parseClock(v: string): number | null {
  const s = oneLine(v).toLowerCase();
  if (/^\d{1,3}(:[0-5]?\d){1,2}$/.test(s)) return s.split(':').reduce((a, p) => a * 60 + Number(p), 0);
  const m = /^(?:(\d{1,6}) ?h(?:ours?|rs?)?)? ?(?:(\d{1,6}) ?m(?:in(?:ute)?s?)?)? ?(?:(\d{1,6}) ?s(?:ec(?:ond)?s?)?)?$/.exec(s);
  return m && (m[1] || m[2] || m[3]) ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : null;
}

/** "Artist - Title", or "ID - ID" when hidden. */
export function entryName(e: TracklistEntry): string {
  if (e.hidden) return 'ID - ID';
  return e.artist ? `${e.artist} - ${cleanTitle(e.title)}` : cleanTitle(e.title);
}

export function formatTracklist(list: Tracklist, format: TracklistFormat): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const lines = list.entries.map((e) => {
    switch (format) {
      case 'youtube':
        // YouTube refuses descriptions with angle brackets in them.
        return `${clockTime(e.startSec)} ${entryName(e)}`.replace(/</g, '(').replace(/>/g, ')');
      case 'mixcloud': {
        // Mixcloud splits on " - ", so a dash inside a name would end up in the wrong field.
        const field = (s: string) => oneLine(s).replace(/ [-–—] /g, ', ');
        return `${e.hidden ? 'ID' : field(e.artist) || 'Unknown artist'} - ${e.hidden ? 'ID' : field(cleanTitle(e.title))} - ${clockTime(e.startSec, 'full')}`;
      }
      case '1001tracklists':
        return `[${clockTime(e.startSec, 'padded')}] ${entryName(e)}${e.label && !e.hidden ? ` [${e.label.toUpperCase()}]` : ''}`;
    }
  });
  const text = `${lines.join('\n')}\n`;
  if (format === 'youtube') {
    if (list.entries.length < 3) warnings.push('YouTube only shows chapters when there are at least three.');
    if (text.length > YOUTUBE_MAX_CHARS) warnings.push(`This is ${text.length} characters, and a YouTube description holds ${YOUTUBE_MAX_CHARS}. Put the rest in a pinned comment.`);
  }
  return { text, warnings };
}

/**
 * DJ Wrapped: a year of Rekordbox play history as a handful of shareable
 * cards. Everything is worked out on this computer from the history
 * Rekordbox already keeps.
 */
import { CARD_W, cardFrame, energyCurve, rect, text, wrapText, type CardPalette, type ShareCard } from './cards.js';
import { DjBrain, genreClass, summariseGig, type GigSummary } from './dj.js';
import type { Track } from './library.js';

export type PersonalityId = 'digger' | 'peak-timer' | 'smooth-operator' | 'shapeshifter' | 'loyalist' | 'deep-diver' | 'marathoner';

export interface DjPersonality {
  id: PersonalityId;
  name: string;
  tagline: string;
  /** The number behind it */
  why: string;
}

export interface DjWrapped {
  year: number;
  sessions: number;
  /** Total tracks played, counting repeats */
  plays: number;
  uniqueTracks: number;
  uniqueArtists: number;
  /** Estimated time on the decks, in minutes */
  minutes: number;
  topTracks: Array<{ track: Track; sessions: number }>;
  topArtists: Array<{ artist: string; plays: number }>;
  topGenres: Array<{ genre: string; pct: number }>;
  /** Plays per Camelot key, e.g. { "8A": 41 } */
  keys: Record<string, number>;
  topKey: { camelot: string; pct: number } | null;
  bpm: { average: number; min: number; max: number };
  energy: number;
  /** Average energy through a set, ten points from first track to last */
  energyShape: number[];
  /** Share of harmonic, in-tempo mixes, 0–100 */
  smoothness: number;
  /** Sessions per month, January first */
  months: number[];
  busiestMonth: number | null;
  longest: { name: string; date: string; tracks: number; minutes: number } | null;
  /** The two tracks mixed together most often this year */
  signatureMix: { from: Track; to: Track; times: number } | null;
  /** Tracks never played out before this year. Null when there is no earlier history to compare with. */
  newTracks: number | null;
  /** Sessions the year before, or null when there were none */
  previousSessions: number | null;
  personality: DjPersonality;
}

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** A history entry this short is a sound check or a mis-click, not a session. */
const MIN_TRACKS = 3;

function realTracks(ts: readonly Track[]): Track[] {
  return ts.filter((t) => !t.isSample);
}

/** Years that have at least one session, newest first. */
export function wrappedYears(brain: DjBrain): number[] {
  const years = new Set<number>();
  for (const s of brain.sessions) if (s.session.date && realTracks(s.tracks).length >= MIN_TRACKS) years.add(Number(s.session.date.slice(0, 4)));
  return [...years].sort((a, b) => b - a);
}

/** This year, except in January, when people want the year that just ended. */
export function defaultWrappedYear(brain: DjBrain, today = new Date()): number | null {
  const years = wrappedYears(brain);
  const want = today.getMonth() === 0 ? today.getFullYear() - 1 : today.getFullYear();
  return years.includes(want) ? want : (years[0] ?? null);
}

function ranked<K>(m: Map<K, number>): Array<[K, number]> {
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** Works out the year. Null when there were no sessions in it. */
export function djWrapped(brain: DjBrain, year: number, top = 5): DjWrapped | null {
  const real = brain.sessions
    .filter((s) => s.session.date && realTracks(s.tracks).length >= MIN_TRACKS)
    .map((s) => ({ session: s.session, tracks: realTracks(s.tracks) }));
  const inYear = (y: number) => real.filter((s) => s.session.date!.startsWith(`${y}-`));
  const list = inYear(year);
  if (!list.length) return null;

  const sums: GigSummary[] = list.map((s) => summariseGig(brain, s));
  const plays = list.flatMap((s) => s.tracks);
  const uniq = new Map(plays.map((t) => [t.id, t]));
  const trackSessions = new Map<string, number>();
  const artists = new Map<string, number>();
  const genres = new Map<string, number>();
  const keys = new Map<string, number>();
  const pairs = new Map<string, { from: Track; to: Track; times: number }>();
  for (const s of list) {
    for (const id of new Set(s.tracks.map((t) => t.id))) trackSessions.set(id, (trackSessions.get(id) ?? 0) + 1);
    s.tracks.forEach((t, i) => {
      if (t.artist) artists.set(t.artist, (artists.get(t.artist) ?? 0) + 1);
      if (t.genre) genres.set(t.genre, (genres.get(t.genre) ?? 0) + 1);
      if (t.camelot) keys.set(t.camelot, (keys.get(t.camelot) ?? 0) + 1);
      const prev = s.tracks[i - 1];
      if (prev && prev.id !== t.id) {
        const k = `${prev.id}>${t.id}`;
        const p = pairs.get(k) ?? { from: prev, to: t, times: 0 };
        p.times++;
        pairs.set(k, p);
      }
    });
  }
  const bpms = plays.map((t) => t.bpm).filter((b) => b > 0);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const months = MONTH_NAMES.map((_, i) => list.filter((s) => Number(s.session.date!.slice(5, 7)) === i + 1).length);
  const monthPlays = MONTH_NAMES.map((_, i) => list.filter((s) => Number(s.session.date!.slice(5, 7)) === i + 1).reduce((a, s) => a + s.tracks.length, 0));
  const energyShape = Array.from({ length: 10 }, (_, i) => {
    const at = sums.map((s) => s.energy[Math.round((i / 9) * (s.energy.length - 1))]!).filter((v) => v !== undefined);
    return Math.round(mean(at) * 10) / 10;
  });
  const mixes = sums.reduce((a, s) => a + s.tracks - 1, 0);
  const earlier = new Set(real.filter((s) => s.session.date! < `${year}-01-01`).flatMap((s) => s.tracks.map((t) => t.id)));
  const longest = [...sums].sort((a, b) => b.minutes - a.minutes)[0]!;
  const keyed = [...keys.values()].reduce((a, b) => a + b, 0);
  const topKey = ranked(keys)[0];
  const signature = [...pairs.values()].sort((a, b) => b.times - a.times)[0];

  const base = {
    year,
    sessions: list.length,
    plays: plays.length,
    uniqueTracks: uniq.size,
    uniqueArtists: artists.size,
    minutes: sums.reduce((a, s) => a + s.minutes, 0),
    topTracks: ranked(trackSessions)
      .map(([id, sessions]) => ({ track: uniq.get(id)!, sessions }))
      .sort((a, b) => b.sessions - a.sessions || b.track.rating - a.track.rating || b.track.playCount - a.track.playCount)
      .slice(0, top),
    topArtists: ranked(artists).slice(0, top).map(([artist, n]) => ({ artist, plays: n })),
    topGenres: ranked(genres).slice(0, top).map(([genre, n]) => ({ genre, pct: Math.round((n / plays.length) * 100) })),
    keys: Object.fromEntries(keys),
    topKey: topKey ? { camelot: topKey[0], pct: Math.round((topKey[1] / keyed) * 100) } : null,
    bpm: { average: Math.round(mean(bpms)), min: bpms.length ? Math.round(Math.min(...bpms)) : 0, max: bpms.length ? Math.round(Math.max(...bpms)) : 0 },
    energy: Math.round(mean(plays.map((t) => brain.energy(t).level)) * 10) / 10,
    energyShape,
    smoothness: mixes ? Math.round(sums.reduce((a, s) => a + s.smoothness * (s.tracks - 1), 0) / mixes) : 0,
    months,
    busiestMonth: list.length > 1 ? busiest(months, monthPlays) : null,
    longest: { name: longest.name, date: longest.date!, tracks: longest.tracks, minutes: longest.minutes },
    signatureMix: signature && signature.times > 1 ? signature : null,
    newTracks: earlier.size ? [...uniq.keys()].filter((id) => !earlier.has(id)).length : null,
    previousSessions: inYear(year - 1).length || null,
  };
  return { ...base, personality: personality(base, plays) };
}

/** Picks the trait that stands out most. Each score is how far past "typical" the DJ is. */
function personality(w: Omit<DjWrapped, 'personality'>, plays: Track[]): DjPersonality {
  const styles = new Map<string, number>();
  for (const t of plays) {
    const g = genreClass(t.genre)?.name;
    if (g) styles.set(g, (styles.get(g) ?? 0) + 1 / plays.length);
  }
  const topStyle = Math.max(0, ...styles.values());
  const fresh = w.uniqueTracks / w.plays;
  const avgLen = w.minutes / w.sessions;
  const all: Array<DjPersonality & { score: number }> = [
    { id: 'digger', name: 'The Digger', tagline: 'You hardly ever play the same record twice.', why: `${w.uniqueTracks} different tracks in ${w.plays} plays`, score: w.sessions >= 3 ? (fresh - 0.75) / 0.25 : 0 },
    { id: 'loyalist', name: 'The Loyalist', tagline: 'You know what works, and you play it like you mean it.', why: `${w.topTracks[0]!.track.title} made it into ${w.topTracks[0]!.sessions} sets`, score: w.sessions >= 3 ? (0.6 - fresh) / 0.4 : 0 },
    { id: 'peak-timer', name: 'The Peak-Timer', tagline: 'You turn up, and so does everyone else.', why: `average energy ${w.energy} out of 10`, score: (w.energy - 6.5) / 2 },
    { id: 'deep-diver', name: 'The Deep Diver', tagline: 'You let the room come to you.', why: `average energy ${w.energy} out of 10`, score: (5 - w.energy) / 2 },
    { id: 'smooth-operator', name: 'The Smooth Operator', tagline: 'Your mixes melt into each other.', why: `${w.smoothness}% of mixes in key and in tempo`, score: (w.smoothness - 70) / 40 },
    { id: 'shapeshifter', name: 'The Shapeshifter', tagline: 'Nobody can guess what you play next.', why: `${styles.size} styles, none over ${Math.max(1, Math.round(topStyle * 100))}% of your plays`, score: styles.size >= 4 ? (0.45 - topStyle) / 0.3 : 0 },
    { id: 'marathoner', name: 'The Marathoner', tagline: 'Last one on, last one off.', why: `about ${hours(avgLen)} per set`, score: (avgLen - 120) / 90 },
  ];
  const { score: _score, ...best } = all.sort((a, b) => b.score - a.score)[0]!;
  return best;
}

/** Most sessions wins; when months tie, the one with more tracks played. */
function busiest(months: number[], plays: number[]): number {
  return months.reduce((best, n, i) => (n > months[best]! || (n === months[best]! && plays[i]! > plays[best]!) ? i : best), 0);
}

function hours(min: number): string {
  if (min < 60) return `${Math.round(min)} minutes`;
  const h = Math.round((min / 60) * 10) / 10;
  return `${h} ${h === 1 ? 'hour' : 'hours'}`;
}

const plural = (n: number, one: string, many = `${one}s`): string => (n === 1 ? one : many);
const num = (n: number): string => n.toLocaleString('en-US');

// ------------------------------------------------------------------ cards

const PALETTES: Record<string, CardPalette> = {
  cover: { from: '#ff5a36', to: '#c2185b', ink: '#ffffff', soft: '#ffd9cc', accent: '#ffe14d' },
  tracks: { from: '#1b1464', to: '#0b0830', ink: '#ffffff', soft: '#b3aef0', accent: '#5ce1e6' },
  genres: { from: '#0f5b4f', to: '#062a2a', ink: '#ffffff', soft: '#a8dccf', accent: '#c8f560' },
  keys: { from: '#23212b', to: '#0c0b10', ink: '#ffffff', soft: '#aba7ba', accent: '#ff8a5c' },
  year: { from: '#ffe14d', to: '#ff9f43', ink: '#231300', soft: '#6b4300', accent: '#c2185b' },
  persona: { from: '#7b2ff7', to: '#f107a3', ink: '#ffffff', soft: '#f3d3ff', accent: '#ffe14d' },
  summary: { from: '#191624', to: '#08070c', ink: '#ffffff', soft: '#a9a4bb', accent: '#ff5a36' },
};

export interface WrappedCardOptions {
  djName?: string;
  /** 1080×1920 story size instead of 1080×1350 */
  story?: boolean;
}

/** Same hue per Camelot number as the Stream Deck keys and the panel. */
function keyColour(camelot: string, strength: number): string {
  const n = Number.parseInt(camelot, 10);
  return `hsl(${((n - 1) * 30 + 90) % 360}, ${Math.round(25 + strength * 60)}%, ${Math.round(20 + strength * 42)}%)`;
}

function keyWheel(w: DjWrapped, cx: number, cy: number, outer: number): string {
  const max = Math.max(1, ...Object.values(w.keys));
  const seg = (code: string, i: number, r0: number, r1: number): string => {
    const a0 = ((i * 30 - 105 + 1) * Math.PI) / 180;
    const a1 = ((i * 30 - 75 - 1) * Math.PI) / 180;
    const p = (rad: number, a: number) => `${(cx + rad * Math.cos(a)).toFixed(1)},${(cy + rad * Math.sin(a)).toFixed(1)}`;
    const strength = (w.keys[code] ?? 0) / max;
    const mid = (a0 + a1) / 2;
    const rm = (r0 + r1) / 2;
    return `<path d="M${p(r0, a0)} L${p(r1, a0)} A${r1},${r1} 0 0 1 ${p(r1, a1)} L${p(r0, a1)} A${r0},${r0} 0 0 0 ${p(r0, a0)} Z" fill="${keyColour(code, strength)}"/>${text(cx + rm * Math.cos(mid), cy + rm * Math.sin(mid) + 11, code, { size: 30, anchor: 'middle', opacity: strength > 0.15 ? 1 : 0.45 })}`;
  };
  // 12 o'clock is 12, then clockwise, as on a printed Camelot wheel.
  return Array.from({ length: 12 }, (_, i) => {
    const n = i === 0 ? 12 : i;
    return seg(`${n}A`, i, outer * 0.42, outer * 0.69) + seg(`${n}B`, i, outer * 0.71, outer);
  }).join('');
}

/** Spreads a curve over most of the 1–10 range, so the shape reads even when energy only moves a little. */
function stretch(e: readonly number[]): number[] {
  const lo = Math.min(...e);
  const span = Math.max(2, Math.max(...e) - lo);
  return e.map((v) => 2 + ((v - lo) / span) * 7.5);
}

function kicker(s: string, p: CardPalette): string {
  return text(80, 128, s, { size: 30, weight: 700, fill: p.accent });
}

/** The cards in posting order. The last one sums up the year in a single image. */
export function wrappedCards(w: DjWrapped, opts: WrappedCardOptions = {}): ShareCard[] {
  const out: ShareCard[] = [];
  const footer = opts.djName ? `${opts.djName} · ${w.year}` : `DJ Wrapped ${w.year}`;
  const add = (id: string, title: string, palette: CardPalette, body: string) =>
    out.push({ id: `dj-wrapped-${w.year}-${id}`, title, svg: cardFrame(`w-${id}`, `${title}, DJ Wrapped ${w.year}`, palette, body, { story: opts.story, footer }) });
  const h = Math.max(1, Math.round(w.minutes / 60));

  // 1. Cover
  {
    const p = PALETTES.cover!;
    // One stray session last year isn't worth bragging about.
    const diff = (w.previousSessions ?? 0) >= 3 ? w.sessions - w.previousSessions! : 0;
    const line = `${w.sessions} ${plural(w.sessions, 'session')}, ${num(w.plays)} tracks played${diff > 0 ? `. That's ${diff} more ${plural(diff, 'session')} than ${w.year - 1}.` : '.'}`;
    add('hours', 'Hours on the decks', p, [
      text(80, 150, opts.djName ? `${opts.djName}'s` : 'My', { size: 64, weight: 700, width: 920 }),
      text(80, 226, `${w.year} DJ Wrapped`, { size: 64, weight: 800 }),
      text(68, 760, num(h), { size: h > 999 ? 340 : 440, weight: 900, spacing: -14 }),
      text(80, 860, `${plural(h, 'hour')} on the decks`, { size: 72, weight: 800, fill: p.accent }),
      ...wrapText(line, 44, 900, 3).map((l, i) => text(80, 960 + i * 60, l, { size: 44, weight: 600 })),
    ].join('\n'));
  }

  // 2. Top tracks
  {
    const p = PALETTES.tracks!;
    const max = w.topTracks[0]!.sessions;
    add('top-tracks', 'Most played tracks', p, [
      kicker(`${w.year} in my booth`, p),
      text(80, 222, max > 1 ? 'The tracks I kept' : 'The tracks that', { size: 78, weight: 800 }),
      text(80, 306, max > 1 ? 'coming back to' : 'made the cut', { size: 78, weight: 800 }),
      ...w.topTracks.slice(0, 5).map((t, i) => {
        const y = 420 + i * 160;
        return [
          text(80, y + 62, String(i + 1), { size: 84, weight: 900, fill: p.accent }),
          text(190, y + 30, t.track.title, { size: 44, weight: 700, width: 640 }),
          text(190, y + 74, t.track.artist, { size: 32, weight: 500, fill: p.soft, width: 640 }),
          rect(190, y + 96, 810, 8, '#ffffff', 4, 0.14),
          rect(190, y + 96, (t.sessions / max) * 810, 8, p.accent, 4),
          text(1000, y + 50, `${t.sessions} ${plural(t.sessions, 'set')}`, { size: 38, weight: 700, anchor: 'end' }),
        ].join('');
      }),
    ].join('\n'));
  }

  // 3. Genres and artists
  if (w.topGenres.length) {
    const p = PALETTES.genres!;
    const max = Math.max(1, w.topGenres[0]!.pct);
    add('sound', 'My sound', p, [
      kicker(`${w.year} in my booth`, p),
      text(80, 222, 'Mostly', { size: 78, weight: 800 }),
      text(80, 322, w.topGenres[0]!.genre, { size: 108, weight: 900, fill: p.accent, width: 920 }),
      ...w.topGenres.slice(0, 5).map((g, i) => {
        const y = 400 + i * 92;
        return [
          rect(80, y, Math.max(12, (g.pct / max) * 780), 66, i ? '#ffffff' : p.accent, 12, i ? 0.16 : 1),
          text(104, y + 45, g.genre, { size: 36, weight: 700, fill: i ? p.ink : '#0b2b22', width: 640 }),
          text(1000, y + 46, `${g.pct}%`, { size: 38, weight: 800, anchor: 'end' }),
        ].join('');
      }),
      ...(w.topArtists.length
        ? [text(80, 960, 'Artists I leaned on', { size: 34, weight: 600, fill: p.soft }), ...w.topArtists.slice(0, 3).map((a, i) => text(80, 1032 + i * 66, a.artist, { size: 52, weight: 800, width: 920 }))]
        : []),
    ].join('\n'));
  }

  // 4. Keys and tempo
  if (w.topKey) {
    const p = PALETTES.keys!;
    add('key-wheel', 'My key wheel', p, [
      kicker(`${w.year} in my booth`, p),
      text(80, 222, `Home key: ${w.topKey.camelot}`, { size: 84, weight: 800 }),
      text(80, 282, `${w.topKey.pct}% of everything I played`, { size: 38, weight: 500, fill: p.soft }),
      keyWheel(w, CARD_W / 2, 700, 360),
      text(CARD_W / 2, 700, String(w.bpm.average), { size: 104, weight: 900, anchor: 'middle' }),
      text(CARD_W / 2, 742, 'average BPM', { size: 28, weight: 600, fill: p.soft, anchor: 'middle' }),
      text(80, 1184, `${w.smoothness}% of mixes in key and in tempo, from ${w.bpm.min} to ${w.bpm.max} BPM`, { size: 38, weight: 600, width: 920 }),
    ].join('\n'));
  }

  // 5. The year, month by month
  if (w.sessions > 1) {
    const p = PALETTES.year!;
    const max = Math.max(...w.months);
    const busy = w.busiestMonth!;
    const lines = [
      w.longest ? `Longest set: ${w.longest.tracks} tracks, about ${hours(w.longest.minutes)}` : '',
      w.signatureMix ? `Favourite mix: ${w.signatureMix.from.title} into ${w.signatureMix.to.title}, ${w.signatureMix.times} times` : '',
      w.newTracks !== null ? `${num(w.newTracks)} tracks played out for the first time` : '',
    ].filter(Boolean);
    add('months', 'Busiest month', p, [
      text(80, 128, `${w.year} in my booth`, { size: 30, weight: 700, fill: p.accent }),
      text(80, 226, `${MONTH_NAMES[busy]} was`, { size: 84, weight: 800, fill: p.ink }),
      text(80, 316, 'the busy one', { size: 84, weight: 800, fill: p.ink }),
      ...w.months.map((n, i) => {
        const bh = n ? Math.max(24, (n / max) * 460) : 6;
        const x = 80 + i * 77.5;
        return [
          rect(x, 860 - bh, 62, bh, i === busy ? p.accent : p.ink, 10, n ? 1 : 0.25),
          n ? text(x + 31, 844 - bh, String(n), { size: 30, weight: 800, fill: p.ink, anchor: 'middle' }) : '',
          text(x + 31, 902, MONTH_NAMES[i]![0]!, { size: 28, weight: 700, fill: p.soft, anchor: 'middle' }),
        ].join('');
      }),
      ...lines.flatMap((l) => wrapText(l, 38, 920, 2)).map((l, i) => text(80, 1000 + i * 54, l, { size: 38, weight: 700, fill: p.ink })),
    ].join('\n'));
  }

  // 6. Personality
  {
    const p = PALETTES.persona!;
    const me = w.personality;
    add('personality', 'My DJ personality', p, [
      text(80, 128, 'My DJ personality', { size: 30, weight: 700, fill: p.accent }),
      ...wrapText(me.name, 132, 920, 3).map((l, i) => text(76, 290 + i * 138, l, { size: 132, weight: 900, spacing: -3 })),
      ...wrapText(me.tagline, 52, 900, 3).map((l, i) => text(80, 640 + i * 68, l, { size: 52, weight: 600 })),
      energyCurve(stretch(w.energyShape), { x: 80, y: 850, w: 920, h: 210 }, p.accent, 'w-persona-e'),
      text(80, 1112, 'How my sets build, first track to last', { size: 30, weight: 600, fill: p.soft }),
      text(80, 1184, me.why, { size: 40, weight: 700, width: 920 }),
    ].join('\n'));
  }

  // 7. One image with everything
  {
    const p = PALETTES.summary!;
    const stat = (n: string, label: string, i: number) => {
      const x = 80 + (i % 2) * 470;
      const y = 300 + Math.floor(i / 2) * 150;
      return text(x, y + 60, n, { size: 88, weight: 900, width: 430 }) + text(x, y + 100, label, { size: 28, weight: 600, fill: p.soft });
    };
    const list = (x: number, title: string, items: string[]) =>
      text(x, 868, title, { size: 28, weight: 700, fill: p.accent }) +
      items.slice(0, 5).map((s, i) => text(x, 924 + i * 56, `${i + 1}  ${s}`, { size: 34, weight: 700, width: 430 })).join('');
    add('summary', 'My year in one image', p, [
      rect(80, 84, 64, 10, p.accent, 5),
      text(80, 180, opts.djName ?? 'My year behind the decks', { size: 72, weight: 900, width: 920 }),
      text(80, 236, `DJ Wrapped ${w.year}`, { size: 38, weight: 600, fill: p.soft }),
      stat(num(h), `${plural(h, 'hour')} on the decks`, 0),
      stat(num(w.sessions), plural(w.sessions, 'session'), 1),
      stat(num(w.uniqueTracks), 'different tracks', 2),
      stat(String(w.bpm.average), 'average BPM', 3),
      energyCurve(stretch(w.energyShape), { x: 80, y: 640, w: 920, h: 130 }, p.accent, 'w-summary-e'),
      list(80, 'Top tracks', w.topTracks.map((t) => t.track.title)),
      list(550, 'Top artists', w.topArtists.map((a) => a.artist)),
      text(80, 1220, [w.personality.name, w.topGenres[0]?.genre, w.topKey?.camelot].filter(Boolean).join('  ·  '), { size: 36, weight: 800, fill: p.accent, width: 920 }),
    ].join('\n'));
  }
  return out;
}

/** Caption text to paste under the post. */
export function wrappedCaption(w: DjWrapped): string {
  const h = Math.max(1, Math.round(w.minutes / 60));
  return `My ${w.year} behind the decks: about ${num(h)} ${plural(h, 'hour')}, ${num(w.sessions)} ${plural(w.sessions, 'session')}, ${num(w.uniqueTracks)} different tracks. Most played: ${w.topTracks[0]!.track.artist ? `${w.topTracks[0]!.track.artist} – ` : ''}${w.topTracks[0]!.track.title}. Apparently I'm ${w.personality.name}. #DJWrapped`;
}

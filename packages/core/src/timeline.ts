/**
 * Set history timeline: how a DJ's sets change over months. Groups
 * Rekordbox history sessions into months, quarters or years and tracks
 * tempo, energy, genres, set length, smoothness and how much new music gets
 * played, then calls out the shifts ("tempo up 4 BPM since spring",
 * "techno overtook house in March").
 */
import { DjBrain, summariseGig, type GigArc, type GigSummary } from './dj.js';
import type { Track } from './library.js';

export type TimelineGrain = 'month' | 'quarter' | 'year';

export interface TimelinePeriod {
  /** "2026-03", "2026-Q1" or "2026" */
  period: string;
  sessions: number;
  tracksPlayed: number;
  uniqueTracks: number;
  minutes: number;
  /** Median of the sessions' average BPM */
  bpm: number;
  bpmRange: [number, number];
  /** Average energy 1–10 */
  energy: number;
  /** Average share of harmonic, in-tempo transitions, 0–100 */
  smoothness: number;
  /** Share of plays that were a track's first time played out, 0–100 */
  debutsPct: number;
  /** Genres by share of plays, top 5 */
  genres: Array<{ genre: string; pct: number }>;
  topTracks: Array<{ track: Track; sessions: number }>;
  arcs: Partial<Record<GigArc, number>>;
  sessionList: Array<{ id: string; name: string; date: string; tracks: number; bpm: number; energy: number; arc: GigArc }>;
}

export interface SetTimeline {
  grain: TimelineGrain;
  from: string | null;
  to: string | null;
  totalSessions: number;
  undatedSessions: number;
  periods: TimelinePeriod[];
  /** Plain-English changes over the range */
  shifts: string[];
  /** Notable moments: first gigs, genre handovers, longest break, busiest period */
  milestones: Array<{ date: string; text: string }>;
  /** Tracks that stayed in the rotation across the most periods */
  staples: Array<{ track: Track; periods: number; first: string; last: string }>;
}

const r1 = (v: number): number => Math.round(v * 10) / 10;
const avg = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function periodOf(date: string, grain: TimelineGrain): string {
  const y = date.slice(0, 4);
  if (grain === 'year') return y;
  const m = Number(date.slice(5, 7));
  return grain === 'quarter' ? `${y}-Q${Math.ceil(m / 3)}` : `${y}-${String(m).padStart(2, '0')}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86_400_000);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function periodLabel(p: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(p);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : p.replace('-', ' ');
}

/** Builds the timeline from the brain's history sessions (newest first in the brain). */
export function setTimeline(brain: DjBrain, opts: { grain?: TimelineGrain; from?: string; to?: string; top?: number } = {}): SetTimeline {
  const grain = opts.grain ?? 'month';
  const top = opts.top ?? 5;
  const dated = brain.sessions.filter((s) => s.session.date && /^\d{4}-\d{2}/.test(s.session.date));
  const inRange = dated
    .filter((s) => (!opts.from || s.session.date! >= opts.from) && (!opts.to || s.session.date!.slice(0, opts.to.length) <= opts.to))
    .sort((a, b) => a.session.date!.localeCompare(b.session.date!));

  // First time each track was ever played (over all history, not just the range).
  const firstPlayed = new Map<string, string>();
  for (const s of [...dated].sort((a, b) => a.session.date!.localeCompare(b.session.date!))) {
    for (const t of s.tracks) if (!firstPlayed.has(t.id)) firstPlayed.set(t.id, s.session.date!);
  }

  const groups = new Map<string, typeof inRange>();
  for (const s of inRange) {
    const k = periodOf(s.session.date!, grain);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(s);
  }

  const trackPeriods = new Map<string, Set<string>>();
  const periods: TimelinePeriod[] = [...groups.entries()].map(([period, list]) => {
    const sums: GigSummary[] = list.map((s) => summariseGig(brain, s));
    const plays = list.flatMap((s) => s.tracks.filter((t) => !t.isSample));
    const uniq = new Map(plays.map((t) => [t.id, t]));
    for (const id of uniq.keys()) (trackPeriods.get(id) ?? trackPeriods.set(id, new Set()).get(id)!).add(period);
    const sessionBpms = list.map((s) => median(s.tracks.filter((t) => !t.isSample && t.bpm > 0).map((t) => t.bpm))).filter((b) => b > 0);
    const allBpms = plays.map((t) => t.bpm).filter((b) => b > 0);
    const genres = new Map<string, number>();
    for (const t of plays) if (t.genre) genres.set(t.genre, (genres.get(t.genre) ?? 0) + 1);
    const debuts = list.reduce((a, s) => a + s.tracks.filter((t) => !t.isSample && firstPlayed.get(t.id) === s.session.date).length, 0);
    const counts = new Map<string, number>();
    for (const s of list) for (const id of new Set(s.tracks.map((t) => t.id))) counts.set(id, (counts.get(id) ?? 0) + 1);
    const arcs: Partial<Record<GigArc, number>> = {};
    for (const s of sums) arcs[s.arc] = (arcs[s.arc] ?? 0) + 1;
    return {
      period,
      sessions: list.length,
      tracksPlayed: plays.length,
      uniqueTracks: uniq.size,
      minutes: sums.reduce((a, s) => a + s.minutes, 0),
      bpm: r1(median(sessionBpms)),
      bpmRange: [allBpms.length ? Math.min(...allBpms) : 0, allBpms.length ? Math.max(...allBpms) : 0] as [number, number],
      energy: r1(avg(plays.map((t) => brain.energy(t).level))),
      smoothness: Math.round(avg(sums.map((s) => s.smoothness))),
      debutsPct: plays.length ? Math.round((debuts / plays.length) * 100) : 0,
      genres: [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([genre, c]) => ({ genre, pct: Math.round((c / Math.max(1, plays.length)) * 100) })),
      topTracks: [...counts.entries()].filter(([, c]) => c > 1 || list.length === 1).sort((a, b) => b[1] - a[1]).slice(0, top).map(([id, c]) => ({ track: uniq.get(id)!, sessions: c })).filter((x) => x.track),
      arcs,
      sessionList: list.map((s, i) => ({ id: s.session.id, name: s.session.name, date: s.session.date!, tracks: sums[i]!.tracks, bpm: r1(sessionBpms[i] ?? 0), energy: r1(avg(sums[i]!.energy)), arc: sums[i]!.arc })),
    };
  });

  return {
    grain,
    from: inRange[0]?.session.date ?? null,
    to: inRange[inRange.length - 1]?.session.date ?? null,
    totalSessions: inRange.length,
    undatedSessions: brain.sessions.length - dated.length,
    periods,
    shifts: describeShifts(periods),
    milestones: milestones(periods, inRange.map((s) => s.session.date!)),
    staples: [...trackPeriods.entries()]
      .filter(([, ps]) => ps.size >= Math.min(3, Math.max(2, Math.ceil(periods.length / 3))))
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, top)
      .map(([id, ps]) => {
        const sorted = [...ps].sort();
        return { track: brain.byId.get(id)!, periods: ps.size, first: sorted[0]!, last: sorted[sorted.length - 1]! };
      })
      .filter((x) => x.track),
  };
}

/** Compares the early and late parts of the range. */
function describeShifts(periods: TimelinePeriod[]): string[] {
  const withData = periods.filter((p) => p.tracksPlayed > 0);
  if (withData.length < 2) return withData.length ? ['Only one period of history so far; play a few more gigs to see trends.'] : [];
  const half = Math.max(1, Math.floor(withData.length / 2));
  const early = withData.slice(0, half);
  const late = withData.slice(withData.length - half);
  const span = `${periodLabel(early[0]!.period)} → ${periodLabel(late[late.length - 1]!.period)}`;
  const weighted = (ps: TimelinePeriod[], f: (p: TimelinePeriod) => number): number => {
    const w = ps.reduce((a, p) => a + p.tracksPlayed, 0);
    return ps.reduce((a, p) => a + f(p) * p.tracksPlayed, 0) / Math.max(1, w);
  };
  const out: string[] = [];
  const bpmA = weighted(early, (p) => p.bpm);
  const bpmB = weighted(late, (p) => p.bpm);
  if (Math.abs(bpmB - bpmA) >= 1.5) out.push(`Tempo ${bpmB > bpmA ? 'up' : 'down'} ${r1(Math.abs(bpmB - bpmA))} BPM (${r1(bpmA)} → ${r1(bpmB)}) over ${span}.`);
  else out.push(`Tempo steady around ${Math.round(bpmB)} BPM over ${span}.`);
  const enA = weighted(early, (p) => p.energy);
  const enB = weighted(late, (p) => p.energy);
  if (Math.abs(enB - enA) >= 0.6) out.push(`Sets got ${enB > enA ? 'harder' : 'deeper'}: average energy ${r1(enA)} → ${r1(enB)} out of 10.`);
  const share = (ps: TimelinePeriod[]): Map<string, number> => {
    const m = new Map<string, number>();
    const total = ps.reduce((a, p) => a + p.tracksPlayed, 0);
    for (const p of ps) for (const g of p.genres) m.set(g.genre, (m.get(g.genre) ?? 0) + (g.pct * p.tracksPlayed) / Math.max(1, total));
    return m;
  };
  const gA = share(early);
  const gB = share(late);
  const deltas = [...new Set([...gA.keys(), ...gB.keys()])].map((g) => ({ g, d: (gB.get(g) ?? 0) - (gA.get(g) ?? 0) })).sort((a, b) => b.d - a.d);
  const up = deltas[0];
  const down = deltas[deltas.length - 1];
  if (up && up.d >= 8) out.push(`More ${up.g}: ${Math.round(gA.get(up.g) ?? 0)}% → ${Math.round(gB.get(up.g) ?? 0)}% of plays.`);
  if (down && down !== up && down.d <= -8) out.push(`Less ${down.g}: ${Math.round(gA.get(down.g) ?? 0)}% → ${Math.round(gB.get(down.g) ?? 0)}% of plays.`);
  const fA = weighted(early, (p) => p.debutsPct);
  const fB = weighted(late, (p) => p.debutsPct);
  if (Math.abs(fB - fA) >= 8) out.push(fB > fA ? `Playing more new music: ${Math.round(fB)}% of plays are debuts, up from ${Math.round(fA)}%.` : `Leaning on proven tracks: debuts fell from ${Math.round(fA)}% to ${Math.round(fB)}% of plays.`);
  const lenA = avg(early.map((p) => p.tracksPlayed / p.sessions));
  const lenB = avg(late.map((p) => p.tracksPlayed / p.sessions));
  if (Math.abs(lenB - lenA) >= 4) out.push(`Sets got ${lenB > lenA ? 'longer' : 'shorter'}: about ${Math.round(lenA)} → ${Math.round(lenB)} tracks per session.`);
  const smA = weighted(early, (p) => p.smoothness);
  const smB = weighted(late, (p) => p.smoothness);
  if (Math.abs(smB - smA) >= 8) out.push(`Mixing ${smB > smA ? 'smoother' : 'more adventurously'}: ${Math.round(smA)}% → ${Math.round(smB)}% harmonic, in-tempo transitions.`);
  const sA = avg(early.map((p) => p.sessions));
  const sB = avg(late.map((p) => p.sessions));
  if (sA && Math.abs(sB - sA) / sA >= 0.5) out.push(`${sB > sA ? 'Busier' : 'Quieter'} lately: ${r1(sA)} → ${r1(sB)} sessions per period.`);
  return out;
}

function milestones(periods: TimelinePeriod[], dates: string[]): Array<{ date: string; text: string }> {
  const out: Array<{ date: string; text: string }> = [];
  if (dates.length) out.push({ date: dates[0]!, text: 'First session in this range.' });
  let prevTop: string | null = null;
  for (const p of periods) {
    const topGenre = p.genres[0]?.genre ?? null;
    if (topGenre && prevTop && topGenre !== prevTop && (p.genres[0]?.pct ?? 0) >= 25) out.push({ date: p.sessionList[0]!.date, text: `${topGenre} took over from ${prevTop} as the main genre (${periodLabel(p.period)}).` });
    if (topGenre) prevTop = topGenre;
  }
  let gap = { days: 0, from: '', to: '' };
  for (let i = 1; i < dates.length; i++) {
    const d = daysBetween(dates[i - 1]!, dates[i]!);
    if (d > gap.days) gap = { days: d, from: dates[i - 1]!, to: dates[i]! };
  }
  if (gap.days >= 45) out.push({ date: gap.to, text: `Back after the longest break: ${gap.days} days without a session (since ${gap.from}).` });
  const ranked = [...periods].sort((a, b) => b.sessions - a.sessions || b.tracksPlayed - a.tracksPlayed);
  const busiest = ranked[0];
  if (busiest && ranked[1] && busiest.sessions >= 2 && busiest.sessions > ranked[1].sessions) out.push({ date: busiest.sessionList[0]!.date, text: `Busiest period: ${periodLabel(busiest.period)} with ${busiest.sessions} sessions.` });
  const fastest = [...periods].filter((p) => p.bpm > 0).sort((a, b) => b.bpm - a.bpm)[0];
  if (fastest && periods.length > 2) out.push({ date: fastest.sessionList[0]!.date, text: `Fastest period: ${periodLabel(fastest.period)} at ${fastest.bpm} BPM.` });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

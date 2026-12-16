/**
 * Curation helpers: the crate digger (forgotten tracks that sound like what
 * you play now), My Tag / genre suggestions learned from how you already tag,
 * and post-gig recaps with a shareable card.
 */
import { DjBrain, genreClass, matchedBpm, summariseGig, transitionValue, type GigSummary, type GigTrackSession } from './dj.js';
import { harmonicMove, tempoDistance } from './keys.js';
import type { Track } from './library.js';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round1 = (v: number): number => Math.round(v * 10) / 10;

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

// ------------------------------------------------------------------ crate digger

export interface DugTrack {
  track: Track;
  score: number;
  /** Tracks from the reference set it mixes into */
  connections: number;
  why: string[];
}

export interface DigOptions {
  /** Reference tracks ("your sound"); default: the last 5 gigs, else your top-rated tracks */
  like?: readonly Track[];
  /** Not played out for this many days (default 365) */
  restingDays?: number;
  /** Skip tracks added in the last N days, which are fresh rather than forgotten (default 60) */
  skipNewerThanDays?: number;
  limit?: number;
  today?: string;
}

/**
 * Digs out tracks that have been sitting unplayed (never played out, or not
 * for a long time) but fit what the DJ plays now: same styles, similar tempo
 * and energy, and many harmonic connections to the reference tracks.
 */
export function digCrate(brain: DjBrain, opts: DigOptions = {}): { reference: string; tracks: DugTrack[] } {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const resting = opts.restingDays ?? 365;
  const skipNew = opts.skipNewerThanDays ?? 60;
  let reference = 'what you played at your last 5 gigs';
  let ref: readonly Track[] = opts.like ?? [];
  if (!ref.length) {
    const recent = brain.sessions.filter((s) => s.session.date && daysBetween(s.session.date, today) <= resting);
    const ids = new Set((recent.length ? recent : brain.sessions).slice(0, 5).flatMap((s) => s.tracks.map((t) => t.id)));
    ref = brain.tracks.filter((t) => ids.has(t.id));
  } else reference = 'the tracks you gave';
  if (!ref.length) {
    ref = brain.tracks.filter((t) => !t.isSample && t.rating >= 4);
    reference = 'your top-rated tracks';
  }
  if (!ref.length) return { reference, tracks: [] };

  const refIds = new Set(ref.map((t) => t.id));
  const genreShare = new Map<string, number>();
  for (const t of ref) {
    const g = genreClass(t.genre)?.name ?? '';
    if (g) genreShare.set(g, (genreShare.get(g) ?? 0) + 1 / ref.length);
  }
  const refBpm = median(ref.map((t) => t.bpm).filter((b) => b > 0));
  const refEnergy = median(ref.map((t) => brain.energy(t).level));
  const sample = ref.length > 60 ? ref.filter((_, i) => i % Math.ceil(ref.length / 60) === 0) : ref;

  const out: DugTrack[] = [];
  for (const t of brain.tracks) {
    if (t.isSample || refIds.has(t.id) || !t.bpm) continue;
    const last = brain.lastPlayed(t.id);
    if (last && daysBetween(last, today) < resting) continue;
    if (!last && t.dateAdded && daysBetween(t.dateAdded, today) < skipNew) continue;
    const g = genreClass(t.genre)?.name ?? '';
    const styleFit = g ? genreShare.get(g) ?? 0 : 0.1;
    const bpmFit = refBpm ? 1 - Math.min(1, tempoDistance(refBpm, t.bpm) / 10) : 0.5;
    const eFit = 1 - Math.min(1, Math.abs(brain.energy(t).level - refEnergy) / 4);
    let connections = 0;
    for (const r of sample) if (transitionValue(brain, r, t, 6, 0, false) !== null) connections++;
    const connFit = Math.min(1, connections / Math.max(3, sample.length * 0.25));
    const score = styleFit * 0.35 + bpmFit * 0.2 + eFit * 0.1 + connFit * 0.25 + (t.rating / 5) * 0.1;
    if (score < 0.35) continue;
    const why: string[] = [];
    why.push(last ? `last played out ${last}` : t.playCount ? `played ${t.playCount}× at home, never at a gig` : 'never played');
    if (g && styleFit >= 0.15) why.push(`${g}, like ${Math.round(styleFit * 100)}% of ${reference}`);
    if (connections) why.push(`mixes into ${connections} of them`);
    if (t.rating >= 4) why.push(`rated ${'★'.repeat(t.rating)}`);
    out.push({ track: t, score: Math.round(score * 1000) / 1000, connections, why });
  }
  out.sort((a, b) => b.score - a.score);
  return { reference, tracks: out.slice(0, opts.limit ?? 40) };
}

// ------------------------------------------------------------------ tag suggestions

export interface TagSuggestion {
  track: Track;
  /** The My Tag to add, or the genre to set */
  value: string;
  kind: 'myTag' | 'genre';
  /** 0–1 */
  confidence: number;
  why: string;
}

interface TagProfile {
  tag: string;
  count: number;
  genres: Map<string, number>;
  bpm: number;
  bpmSpread: number;
  energy: number;
  minorShare: number;
  artists: Set<string>;
}

/**
 * Learns what each of the DJ's My Tags means (style, tempo, energy, minor or
 * major, artists) from the tracks already tagged, and suggests tags for
 * similar untagged tracks. Also suggests a genre for tracks without one from
 * the artist's other tracks.
 */
export function suggestTags(brain: DjBrain, opts: { minTagged?: number; limit?: number; minConfidence?: number; tags?: string[] } = {}): TagSuggestion[] {
  const minTagged = opts.minTagged ?? 5;
  const minConf = opts.minConfidence ?? 0.6;
  const real = brain.tracks.filter((t) => !t.isSample);
  const byTag = new Map<string, Track[]>();
  for (const t of real) for (const tag of t.myTags) (byTag.get(tag) ?? byTag.set(tag, []).get(tag)!).push(t);
  const wanted = opts.tags?.map((x) => x.toLowerCase());
  const profiles: TagProfile[] = [];
  for (const [tag, list] of byTag) {
    if (list.length < minTagged) continue;
    if (wanted && !wanted.includes(tag.toLowerCase())) continue;
    const genres = new Map<string, number>();
    for (const t of list) {
      const g = genreClass(t.genre)?.name ?? '?';
      genres.set(g, (genres.get(g) ?? 0) + 1 / list.length);
    }
    const bpms = list.map((t) => t.bpm).filter((b) => b > 0);
    const mid = median(bpms);
    const spread = Math.max(2, median(bpms.map((b) => Math.abs(matchedBpm(mid, b) - mid))) * 1.5);
    const keyed = list.filter((t) => t._key);
    profiles.push({
      tag,
      count: list.length,
      genres,
      bpm: mid,
      bpmSpread: spread,
      energy: list.reduce((a, t) => a + brain.energy(t).level, 0) / list.length,
      minorShare: keyed.length ? keyed.filter((t) => t._key!.letter === 'A').length / keyed.length : 0.5,
      artists: new Set(list.map((t) => t.artist).filter(Boolean)),
    });
  }

  const out: TagSuggestion[] = [];
  // A tag is only distinctive if it doesn't cover most of the library.
  const usable = profiles.filter((p) => p.count < real.length * 0.5);
  for (const t of real) {
    if (t.myTags.length || !t.bpm) continue;
    let best: { p: TagProfile; c: number } | null = null;
    for (const p of usable) {
      const g = genreClass(t.genre)?.name ?? '?';
      const gFit = p.genres.get(g) ?? 0;
      if (gFit < 0.2 && !p.artists.has(t.artist)) continue;
      const bFit = Math.exp(-Math.pow(Math.abs(matchedBpm(p.bpm, t.bpm) - p.bpm) / p.bpmSpread, 2) / 2);
      const eFit = 1 - Math.min(1, Math.abs(brain.energy(t).level - p.energy) / 3);
      const mode = t._key ? (t._key.letter === 'A' ? p.minorShare : 1 - p.minorShare) : 0.5;
      const c = clamp(gFit * 0.4 + bFit * 0.25 + eFit * 0.2 + mode * 0.05 + (p.artists.has(t.artist) ? 0.15 : 0), 0, 1);
      if (!best || c > best.c) best = { p, c };
    }
    if (best && best.c >= minConf) {
      const p = best.p;
      out.push({ track: t, kind: 'myTag', value: p.tag, confidence: round1(best.c * 10) / 10, why: `Like your ${p.count} "${p.tag}" tracks: ${[...p.genres.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''} around ${Math.round(p.bpm)} BPM, energy ~${round1(p.energy)}${p.artists.has(t.artist) ? `, and you tagged other ${t.artist} tracks this way` : ''}` });
    }
  }

  // Genre from the artist's other tracks
  const artistGenres = new Map<string, Map<string, number>>();
  for (const t of real) {
    if (!t.artist || !t.genre) continue;
    const m = artistGenres.get(t.artist) ?? artistGenres.set(t.artist, new Map()).get(t.artist)!;
    m.set(t.genre, (m.get(t.genre) ?? 0) + 1);
  }
  for (const t of real) {
    if (t.genre || !t.artist) continue;
    const m = artistGenres.get(t.artist);
    if (!m) continue;
    const total = [...m.values()].reduce((a, b) => a + b, 0);
    const [g, n] = [...m.entries()].sort((a, b) => b[1] - a[1])[0]!;
    const conf = (n / total) * Math.min(1, total / 3);
    if (conf >= minConf) out.push({ track: t, kind: 'genre', value: g, confidence: round1(conf * 10) / 10, why: `${n} of ${total} other ${t.artist} tracks are ${g}` });
  }
  out.sort((a, b) => b.confidence - a.confidence);
  return out.slice(0, opts.limit ?? 100);
}

// ------------------------------------------------------------------ post-gig recap

export interface GigRecap extends GigSummary {
  /** Tracks played out for the first time at this gig */
  debuts: Track[];
  /** Tracks you hadn't played at a gig for 6+ months */
  comebacks: Track[];
  peak: { track: Track; energy: number; position: number } | null;
  smoothest: { from: Track; to: Track; why: string } | null;
  roughest: { from: Track; to: Track; why: string } | null;
  /** Longest run of harmonic, in-tempo mixes */
  longestFlow: number;
  keysUsed: number;
  highlights: string[];
}

export function gigRecap(brain: DjBrain, s: GigTrackSession): GigRecap {
  const sum = summariseGig(brain, s);
  const ts = s.tracks.filter((t) => !t.isSample);
  const date = s.session.date ?? '';
  const earlier = brain.sessions.filter((x) => (x.session.date ?? '') < date || (x.session.date === date && x.session.id !== s.session.id && x.session.id < s.session.id));
  const before = new Map<string, string>();
  for (const e of earlier) for (const t of e.tracks) if ((before.get(t.id) ?? '') < (e.session.date ?? '')) before.set(t.id, e.session.date ?? '');
  const debuts = ts.filter((t) => !before.has(t.id));
  const comebacks = date ? ts.filter((t) => before.has(t.id) && before.get(t.id) && daysBetween(before.get(t.id)!, date) >= 180) : [];

  let peak: GigRecap['peak'] = null;
  for (let i = 0; i < ts.length; i++) {
    const e = brain.energy(ts[i]!).level;
    if (!peak || e > peak.energy) peak = { track: ts[i]!, energy: e, position: i + 1 };
  }

  const mixes = ts.slice(1).map((t, i) => {
    const a = ts[i]!;
    const v = transitionValue(brain, a, t, 16, 0, true) ?? 0;
    const move = harmonicMove(a._key, t._key);
    const shift = Math.round(tempoDistance(a.bpm, t.bpm) * 10) / 10;
    return { from: a, to: t, v, smooth: move !== 'clash' && shift <= 6, why: `${move ?? 'key unknown'}, ${shift}% pitch` };
  });
  let run = 0;
  let longest = 0;
  for (const m of mixes) {
    run = m.smooth ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const sorted = [...mixes].sort((a, b) => b.v - a.v);
  const keysUsed = new Set(ts.map((t) => t.camelot).filter(Boolean)).size;

  const highlights: string[] = [];
  highlights.push(`${sum.tracks} tracks in about ${sum.minutes >= 60 ? `${Math.floor(sum.minutes / 60)}h ${String(sum.minutes % 60).padStart(2, '0')}m` : `${sum.minutes} min`}, ${sum.bpm.start} → ${sum.bpm.end} BPM.`);
  highlights.push(`${sum.smoothness}% of mixes were harmonic and in tempo${longest > 2 ? `, with a run of ${longest} smooth mixes in a row` : ''}.`);
  const pk = peak as GigRecap['peak'];
  if (pk) highlights.push(`Peak moment: track ${pk.position}, ${pk.track.artist} – ${pk.track.title} (energy ${pk.energy}).`);
  if (debuts.length) highlights.push(`${debuts.length} track${debuts.length > 1 ? 's' : ''} played out for the first time.`);
  if (comebacks.length) highlights.push(`${comebacks.length} comeback${comebacks.length > 1 ? 's' : ''} you hadn't played in 6+ months.`);
  if (sum.topGenres.length) highlights.push(`Mostly ${sum.topGenres.join(', ')}.`);

  return {
    ...sum,
    debuts,
    comebacks,
    peak,
    smoothest: sorted[0] ? { from: sorted[0].from, to: sorted[0].to, why: sorted[0].why } : null,
    roughest: sorted.length > 1 ? { from: sorted[sorted.length - 1]!.from, to: sorted[sorted.length - 1]!.to, why: sorted[sorted.length - 1]!.why } : null,
    longestFlow: longest,
    keysUsed,
    highlights,
  };
}

function x(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** A 1080×1350 shareable recap card (SVG) with the energy curve, stats and the peak track. */
export function recapCardSvg(r: GigRecap, opts: { title?: string; djName?: string } = {}): string {
  const W = 1080;
  const H = 1350;
  const e = r.energy.length ? r.energy : [5];
  const cx = (i: number): number => 80 + (e.length > 1 ? (i / (e.length - 1)) * (W - 160) : (W - 160) / 2);
  const cy = (v: number): number => 760 - ((clamp(v, 1, 10) - 1) / 9) * 300;
  const line = e.map((v, i) => `${cx(i).toFixed(1)},${cy(v).toFixed(1)}`).join(' ');
  const area = `80,760 ${line} ${cx(e.length - 1).toFixed(1)},760`;
  const stat = (n: string, label: string, i: number): string =>
    `<g transform="translate(${80 + i * 240},860)"><text class="rc-n">${x(n)}</text><text class="rc-l" y="44">${x(label)}</text></g>`;
  const hours = r.minutes >= 60 ? `${Math.floor(r.minutes / 60)}h${String(r.minutes % 60).padStart(2, '0')}` : `${r.minutes}m`;
  const peak = r.peak ? clip(`${r.peak.track.artist} – ${r.peak.track.title}`, 46) : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#15121f"/><stop offset="1" stop-color="#05050a"/></linearGradient>
  <linearGradient id="en" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#4f8cff"/><stop offset="0.6" stop-color="#ff5a36"/><stop offset="1" stop-color="#ffcf3d"/></linearGradient>
  <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff5a36" stop-opacity="0.45"/><stop offset="1" stop-color="#ff5a36" stop-opacity="0"/></linearGradient>
  <style>
    text { font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; fill: #fff; }
    .rc-k { font-size: 28px; letter-spacing: 6px; fill: #ff5a36; font-weight: 700; }
    .rc-t { font-size: 76px; font-weight: 800; } .rc-s { font-size: 32px; fill: #a9a6b8; }
    .rc-n { font-size: 72px; font-weight: 800; } .rc-l { font-size: 26px; fill: #a9a6b8; }
    .rc-h { font-size: 30px; fill: #d9d6e6; } .rc-f { font-size: 24px; fill: #6f6c80; }
  </style>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
<text x="80" y="140" class="rc-k">GIG RECAP</text>
<text x="80" y="240" class="rc-t">${x(clip(opts.title ?? r.name, 22))}</text>
<text x="80" y="296" class="rc-s">${x([opts.djName, r.date, r.arc !== 'flat' ? `${r.arc} set` : ''].filter(Boolean).join(' · '))}</text>
<polygon points="${area}" fill="url(#fill)"/>
<polyline points="${line}" fill="none" stroke="url(#en)" stroke-width="8" stroke-linejoin="round" stroke-linecap="round"/>
${r.peak ? `<circle cx="${cx(r.peak.position - 1).toFixed(1)}" cy="${cy(r.peak.energy).toFixed(1)}" r="14" fill="#ffcf3d"/>` : ''}
<text x="80" y="800" class="rc-f">ENERGY THROUGH THE NIGHT</text>
${stat(String(r.tracks), 'tracks', 0)}${stat(hours, 'on the decks', 1)}${stat(`${r.smoothness}%`, 'smooth mixes', 2)}${stat(String(r.debuts.length), 'debuts', 3)}
${peak ? `<text x="80" y="1060" class="rc-l">PEAK MOMENT</text><text x="80" y="1110" class="rc-h">${x(peak)}</text>` : ''}
<text x="80" y="1180" class="rc-l">${x(`${r.bpm.start} → ${r.bpm.end} BPM · ${r.keysUsed} keys${r.topGenres.length ? ` · ${r.topGenres.slice(0, 2).join(', ')}` : ''}`)}</text>
<text x="80" y="1290" class="rc-f">Made with Rekordbox Companion</text>
</svg>
`;
}

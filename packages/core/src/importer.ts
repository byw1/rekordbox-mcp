/**
 * Playlist import from streaming services: read a public Spotify, Beatport
 * or SoundCloud playlist (or pasted text / CSV), match each track to the
 * Rekordbox library, and list what's missing with links to buy it.
 *
 * Uses only public pages, with no account or API key: Spotify's embed page,
 * Beatport's chart/playlist pages and SoundCloud's playlist page all carry
 * the track list as JSON. When a service shows only part of a list publicly,
 * the result says so and pasted text (e.g. an Exportify CSV) fills the gap.
 */
import type { Track } from './library.js';

export type ImportService = 'spotify' | 'beatport' | 'soundcloud' | 'text';

export interface ExternalTrack {
  title: string;
  artists: string[];
  /** Mix / version name when the service gives it separately ("Extended Mix") */
  mix?: string;
  remixers?: string[];
  durationSec?: number;
  isrc?: string;
  bpm?: number;
  key?: string;
  url?: string;
}

export interface ExternalPlaylist {
  service: ImportService;
  name: string;
  url?: string;
  tracks: ExternalTrack[];
  /** False when the public page showed only part of the list */
  complete: boolean;
  notes: string[];
}

// ------------------------------------------------------------------ URLs

export interface PlaylistRef {
  service: Exclude<ImportService, 'text'>;
  kind: string;
  id: string;
  url: string;
}

export function parsePlaylistUrl(input: string): PlaylistRef | null {
  const s = input.trim();
  const sp = /^spotify:(playlist|album|track):([A-Za-z0-9]+)$/.exec(s);
  if (sp) return { service: 'spotify', kind: sp[1]!, id: sp[2]!, url: `https://open.spotify.com/${sp[1]}/${sp[2]}` };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    const i = parts.findIndex((p) => ['playlist', 'album', 'track'].includes(p));
    if (i >= 0 && parts[i + 1]) return { service: 'spotify', kind: parts[i]!, id: parts[i + 1]!, url: `https://open.spotify.com/${parts[i]}/${parts[i + 1]}` };
    return null;
  }
  if (host === 'spotify.link') return { service: 'spotify', kind: 'short', id: parts[0] ?? '', url: s };
  if (host.endsWith('beatport.com')) {
    const kind = ['chart', 'playlists', 'release', 'track', 'top-100', 'genre'].find((k) => parts.includes(k));
    if (!kind) return null;
    return { service: 'beatport', kind, id: parts[parts.length - 1] ?? '', url: `${u.origin}${u.pathname}` };
  }
  if (host === 'soundcloud.com' || host === 'm.soundcloud.com' || host === 'on.soundcloud.com') {
    if (host === 'on.soundcloud.com') return { service: 'soundcloud', kind: 'short', id: parts[0] ?? '', url: s };
    if (parts.length < 2) return null;
    const kind = parts[1] === 'sets' ? 'playlist' : 'track';
    return { service: 'soundcloud', kind, id: parts.join('/'), url: `https://soundcloud.com/${parts.join('/')}` };
  }
  return null;
}

// ------------------------------------------------------------------ fetching

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: 'follow' }) => Promise<{ ok: boolean; status: number; url?: string; text(): Promise<string> }>;

export class ImportError extends Error {}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

async function getPage(url: string, fetchImpl: FetchLike): Promise<{ html: string; finalUrl: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetchImpl(url, { headers: { 'user-agent': UA, 'accept-language': 'en' }, signal: ctl.signal, redirect: 'follow' });
    if (r.status === 404) throw new ImportError("That playlist wasn't found. Check the link, and that the playlist is public.");
    if (r.status === 401 || r.status === 403) throw new ImportError(`The service refused the request (HTTP ${r.status}). If the playlist is private, make it public or paste its track list instead.`);
    if (!r.ok) throw new ImportError(`The service answered HTTP ${r.status}. Try again later, or paste the track list instead.`);
    return { html: await r.text(), finalUrl: r.url || url };
  } catch (e) {
    if (e instanceof ImportError) throw e;
    throw new ImportError(`Couldn't reach ${new URL(url).hostname} (${(e as Error).name === 'AbortError' ? 'timed out' : (e as Error).message}). Check the internet connection, or paste the track list instead.`);
  } finally {
    clearTimeout(timer);
  }
}

function nextData(html: string): unknown {
  const m = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!);
  } catch {
    return null;
  }
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function ogTitle(html: string): string {
  const m = /<meta[^>]+property="og:title"[^>]+content="([^"]*)"/.exec(html) ?? /<title>([^<]*)<\/title>/.exec(html);
  return m ? decodeEntities(m[1]!).trim() : '';
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** No real name is this long; a damaged tag full of spaces would make the matching below crawl. */
export const clipName = (s: string): string => s.slice(0, 1000);

/** Splits a credit like "A, B & C feat. D" into names. */
export function splitArtists(s: string): string[] {
  return clipName(s)
    .replace(/ /g, ' ')
    .split(/\s*[,;&/+]\s*|\s+(?:feat\.?|ft\.?|featuring|vs\.?|and)\s+|\s+[x×]\s+/i)
    .map((a) => a.trim())
    .filter(Boolean);
}

/** Spotify: the public embed page carries the list (first 100 tracks). */
export function parseSpotifyEmbed(html: string): ExternalPlaylist {
  const data = nextData(html) as Json | null;
  const entity = (((data?.props as Json)?.pageProps as Json)?.state as Json)?.data as Json | undefined;
  const e = entity?.entity as Json | undefined;
  if (!e) throw new ImportError("Couldn't read the playlist from Spotify's page. Make sure it's public, or paste the track list instead.");
  const list = Array.isArray(e.trackList) ? (e.trackList as Json[]) : [];
  const tracks: ExternalTrack[] = list
    .filter((t) => typeof t.title === 'string')
    .map((t) => ({
      title: String(t.title),
      artists: splitArtists(String(t.subtitle ?? '')),
      durationSec: typeof t.duration === 'number' ? Math.round(t.duration / 1000) : undefined,
      url: typeof t.uri === 'string' ? t.uri : undefined,
    }));
  if (!tracks.length && e.type === 'track' && typeof e.name === 'string') {
    tracks.push({ title: String(e.name), artists: splitArtists(((e.artists as Json[]) ?? []).map((a) => String(a.name ?? '')).join(', ') || String(e.subtitle ?? '')), durationSec: typeof e.duration === 'number' ? Math.round(e.duration / 1000) : undefined });
  }
  const notes: string[] = [];
  const complete = tracks.length < 100;
  if (!complete) notes.push("Spotify's public page lists the first 100 tracks. For longer playlists, export a CSV with Exportify (exportify.net) and paste it.");
  return { service: 'spotify', name: String(e.name ?? e.title ?? 'Spotify playlist'), tracks, complete, notes };
}

function beatportTrack(o: Json): ExternalTrack | null {
  if (typeof o.name !== 'string' || !Array.isArray(o.artists)) return null;
  const names = (o.artists as unknown[]).filter(isObj).map((a) => String(a.name ?? '')).filter(Boolean);
  if (!names.length) return null;
  const remixers = Array.isArray(o.remixers) ? (o.remixers as unknown[]).filter(isObj).map((a) => String(a.name ?? '')).filter(Boolean) : [];
  const len = typeof o.length_ms === 'number' ? o.length_ms / 1000 : typeof o.length === 'string' && /^\d+:\d{2}$/.test(o.length) ? Number(o.length.split(':')[0]) * 60 + Number(o.length.split(':')[1]) : undefined;
  const key = isObj(o.key) ? String(o.key.name ?? '') : typeof o.key === 'string' ? o.key : undefined;
  return {
    title: o.name,
    artists: names,
    mix: typeof o.mix_name === 'string' ? o.mix_name : undefined,
    remixers: remixers.length ? remixers : undefined,
    durationSec: len ? Math.round(len) : undefined,
    isrc: typeof o.isrc === 'string' ? o.isrc : undefined,
    bpm: typeof o.bpm === 'number' ? o.bpm : undefined,
    key: key || undefined,
    url: typeof o.id === 'number' || typeof o.id === 'string' ? `https://www.beatport.com/track/-/${o.id}` : undefined,
  };
}

/** Beatport: chart, playlist and release pages carry tracks in __NEXT_DATA__. */
export function parseBeatportPage(html: string): ExternalPlaylist {
  const data = nextData(html);
  if (!data) throw new ImportError("Couldn't read the track list from Beatport's page. Paste the track list instead.");
  // The track list is the longest array of track-shaped objects on the page.
  let best: ExternalTrack[] = [];
  let name = '';
  const walk = (v: unknown, depth: number): void => {
    if (depth > 14) return;
    if (Array.isArray(v)) {
      const ts = v.filter(isObj).map(beatportTrack).filter((t): t is ExternalTrack => !!t);
      if (ts.length > best.length) best = ts;
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (!isObj(v)) return;
    if (!name && typeof v.name === 'string' && (typeof v.track_count === 'number' || 'tracks' in v || 'track_count' in v)) name = v.name;
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(data, 0);
  if (!best.length) throw new ImportError('No tracks found on that Beatport page. Try a chart or playlist link, or paste the track list.');
  const seen = new Set<string>();
  const tracks = best.filter((t) => {
    const k = `${t.artists.join(',')}|${t.title}|${t.mix ?? ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { service: 'beatport', name: name || ogTitle(html).replace(/\s*[:|–-]\s*Beatport.*$/i, '') || 'Beatport playlist', tracks, complete: true, notes: [] };
}

/** SoundCloud: the playlist page hydrates the first few tracks in full; the rest are ids only. */
export function parseSoundCloudPage(html: string): ExternalPlaylist {
  const m = /window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);\s*<\/script>/.exec(html);
  let items: Json[] = [];
  try {
    items = m ? (JSON.parse(m[1]!) as Json[]) : [];
  } catch {
    items = [];
  }
  const pl = items.find((x) => x.hydratable === 'playlist')?.data as Json | undefined;
  const sound = items.find((x) => x.hydratable === 'sound')?.data as Json | undefined;
  const list = pl ? ((pl.tracks as Json[]) ?? []) : sound ? [sound] : [];
  if (!list.length) throw new ImportError("Couldn't read that SoundCloud page. Make sure the playlist is public, or paste the track list instead.");
  const tracks: ExternalTrack[] = [];
  let hidden = 0;
  for (const t of list) {
    if (typeof t.title !== 'string') {
      hidden++;
      continue;
    }
    const meta = (t.publisher_metadata as Json | null) ?? {};
    let title = t.title;
    let artist = typeof meta.artist === 'string' ? meta.artist : '';
    const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
    if (dash && (!artist || normaliseText(dash[1]!) === normaliseText(artist))) {
      artist = dash[1]!;
      title = dash[2]!;
    }
    if (!artist) artist = String(((t.user as Json | undefined)?.username as string | undefined) ?? '');
    tracks.push({
      title,
      artists: splitArtists(artist),
      durationSec: typeof t.duration === 'number' ? Math.round(t.duration / 1000) : undefined,
      isrc: typeof meta.isrc === 'string' ? meta.isrc : undefined,
      url: typeof t.permalink_url === 'string' ? t.permalink_url : undefined,
    });
  }
  const notes: string[] = [];
  if (hidden) notes.push(`SoundCloud's public page shows full details for the first ${tracks.length} of ${tracks.length + hidden} tracks. Copy the rest of the track list from SoundCloud and paste it to match them too.`);
  return { service: 'soundcloud', name: String(pl?.title ?? sound?.title ?? 'SoundCloud playlist'), tracks, complete: hidden === 0, notes };
}

/** Reads a public playlist from Spotify, Beatport or SoundCloud. */
export async function fetchPlaylist(url: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<ExternalPlaylist> {
  let ref = parsePlaylistUrl(url);
  if (!ref) throw new ImportError('That link isn\'t a Spotify, Beatport or SoundCloud playlist. Paste the track list instead (one "Artist - Title" per line, or a CSV).');
  if (ref.kind === 'short') {
    const { finalUrl } = await getPage(ref.url, fetchImpl);
    const real = parsePlaylistUrl(finalUrl);
    if (!real || real.kind === 'short') throw new ImportError("Couldn't follow that short link. Open it in a browser and paste the full link.");
    ref = real;
  }
  let out: ExternalPlaylist;
  if (ref.service === 'spotify') {
    const { html } = await getPage(`https://open.spotify.com/embed/${ref.kind}/${ref.id}`, fetchImpl);
    out = parseSpotifyEmbed(html);
  } else if (ref.service === 'beatport') {
    out = parseBeatportPage((await getPage(ref.url, fetchImpl)).html);
  } else {
    out = parseSoundCloudPage((await getPage(ref.url, fetchImpl)).html);
  }
  return { ...out, url: ref.url };
}

// ------------------------------------------------------------------ pasted text

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const delim = (text.split('\n')[0]!.match(/\t/g)?.length ?? 0) > (text.split('\n')[0]!.match(/,/g)?.length ?? 0) ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

function cleanLine(line: string): string {
  return line
    .replace(/^\s*(?:\d{1,3}[.)]|\[?\d{1,2}(?::\d{2}){1,2}\]?|[-*•]\s)\s*/, '')
    .replace(/\s+\[[^\]]*(?:free download|out now|premiere)[^\]]*\]\s*$/i, '')
    .trim();
}

/**
 * Parses pasted text: a CSV with title/artist columns (Exportify, Beatport,
 * Rekordbox, TIDAL exports), an M3U file, or one track per line as
 * "Artist - Title" or "Title by Artist".
 */
export function parsePlaylistText(text: string, name = 'Imported playlist'): ExternalPlaylist {
  const t = text.replace(/^﻿/, '');
  const notes: string[] = [];
  const firstLine = t.split(/\r?\n/)[0] ?? '';
  if (/(track name|title|name)/i.test(firstLine) && /artist/i.test(firstLine) && /[,\t]/.test(firstLine)) {
    const rows = parseCsv(t);
    const head = rows[0]!.map((h) => h.trim().toLowerCase());
    const col = (...names: RegExp[]): number => head.findIndex((h) => names.some((n) => n.test(h)));
    const iTitle = col(/^track name$/, /^title$/, /^track title$/, /^name$/, /^track$/);
    const iArtist = col(/^artist name\(s\)$/, /^artists?$/, /^artist name$/, /^artist\(s\)$/);
    const iMix = col(/^mix( name)?$/, /^version$/);
    const iRemixer = col(/^remixers?$/);
    const iDurMs = col(/duration \(ms\)/);
    const iDur = col(/^(duration|length|time)$/);
    const iIsrc = col(/^isrc$/);
    const iBpm = col(/^(bpm|tempo)$/);
    if (iTitle >= 0) {
      const tracks: ExternalTrack[] = [];
      for (const r of rows.slice(1)) {
        const title = (r[iTitle] ?? '').trim();
        if (!title) continue;
        const dur = iDurMs >= 0 ? Number(r[iDurMs]) / 1000 : iDur >= 0 ? clockToSec(r[iDur] ?? '') : NaN;
        tracks.push({
          title,
          artists: splitArtists(iArtist >= 0 ? (r[iArtist] ?? '') : ''),
          mix: iMix >= 0 ? r[iMix]?.trim() || undefined : undefined,
          remixers: iRemixer >= 0 && r[iRemixer]?.trim() ? splitArtists(r[iRemixer]!) : undefined,
          durationSec: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : undefined,
          isrc: iIsrc >= 0 ? r[iIsrc]?.trim() || undefined : undefined,
          bpm: iBpm >= 0 && Number(r[iBpm]) > 0 ? Number(r[iBpm]) : undefined,
        });
      }
      return { service: 'text', name, tracks, complete: true, notes };
    }
  }
  const tracks: ExternalTrack[] = [];
  let pendingDur: number | undefined;
  let skipped = 0;
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const inf = /^#EXTINF:(-?\d+)[^,]*,(.*)$/.exec(line);
    if (inf) {
      pendingDur = Number(inf[1]) > 0 ? Number(inf[1]) : undefined;
      const parsed = splitLine(inf[2]!.trim());
      if (parsed) tracks.push({ ...parsed, durationSec: pendingDur });
      pendingDur = undefined;
      continue;
    }
    if (line.startsWith('#')) continue;
    if (/^(?:[a-z]:\\|\/|file:)/i.test(line) && /\.(mp3|wav|aiff?|flac|m4a)$/i.test(line)) {
      // Bare file path from an M3U: use the file name.
      const base = line.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
      const parsed = splitLine(base);
      if (parsed && !tracks.some((x) => x.title === parsed.title && x.artists.join() === parsed.artists.join())) tracks.push(parsed);
      continue;
    }
    const parsed = splitLine(cleanLine(line));
    if (parsed) tracks.push(parsed);
    else skipped++;
  }
  if (skipped) notes.push(`${skipped} line${skipped > 1 ? 's' : ''} didn't look like "Artist - Title" and ${skipped > 1 ? 'were' : 'was'} matched by title only.`);
  return { service: 'text', name, tracks, complete: true, notes };
}

function clockToSec(s: string): number {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(s.trim());
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN;
}

function splitLine(line: string): ExternalTrack | null {
  if (!line) return null;
  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(line);
  if (dash) return { title: dash[2]!.trim(), artists: splitArtists(dash[1]!) };
  const by = /^(.+?)\s+by\s+(.+)$/i.exec(line);
  if (by) return { title: by[1]!.trim(), artists: splitArtists(by[2]!) };
  return { title: line, artists: [] };
}

// ------------------------------------------------------------------ matching

export function normaliseText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const VERSION_WORDS = /\b(remix|mix|edit|dub|rework|bootleg|vip|version|instrumental|refix|remaster(ed)?|flip|reprise|acapella|live|rmx)\b/;
const ORIGINAL = /^(original|extended|club|radio|main|album|single|12|12 inch|7 inch|short|long)?\s*(mix|edit|version)?$/;

/** Splits a title into the song name, its version ("bicep remix", "" for original/extended) and featured artists. */
export function splitTitle(title: string, mix?: string): { base: string; version: string; featuring: string[] } {
  const featuring: string[] = [];
  let t = clipName(title).replace(/\s*[([]\s*(?:feat|ft|featuring)\.?\s+([^)\]]+)[)\]]/gi, (_m, who: string) => {
    featuring.push(...splitArtists(who));
    return ' ';
  });
  t = t.replace(/\s+(?:feat|ft|featuring)\.?\s+(.+?)(?=\s*[([]|\s+-\s+|$)/i, (_m, who: string) => {
    featuring.push(...splitArtists(who));
    return ' ';
  });
  const versions: string[] = [];
  t = t.replace(/\s*[([]([^)\]]*)[)\]]/g, (m, inner: string) => {
    const n = normaliseText(inner);
    if (VERSION_WORDS.test(n) || ORIGINAL.test(n)) {
      versions.push(n);
      return ' ';
    }
    return m;
  });
  const suffix = /\s+-\s+([^-]+)$/.exec(t);
  if (suffix && VERSION_WORDS.test(normaliseText(suffix[1]!))) {
    versions.push(normaliseText(suffix[1]!));
    t = t.slice(0, suffix.index);
  }
  if (mix) versions.push(normaliseText(mix));
  const version = versions.map((v) => (ORIGINAL.test(v) ? '' : v)).filter(Boolean)[0] ?? '';
  return { base: normaliseText(t), version, featuring };
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const x = s.replace(/\s+/g, ' ');
  for (let i = 0; i < x.length - 1; i++) {
    const g = x.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** Sørensen–Dice similarity on character bigrams, 0–1. */
export function similarity(a: string, b: string): number {
  if (a === b) return a ? 1 : 0;
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) ?? 0);
  return (2 * inter) / (a.length - 1 + (b.length - 1));
}

interface Prepared {
  base: string;
  version: string;
  artists: string[];
  tokens: string[];
}

function prepare(title: string, artists: string[], mix?: string, remixers?: string[]): Prepared {
  const s = splitTitle(title, mix);
  let version = s.version;
  if (!version && remixers?.length && mix && !ORIGINAL.test(normaliseText(mix))) version = normaliseText(`${remixers.join(' ')} remix`);
  const names = [...artists, ...s.featuring].map(normaliseText).filter(Boolean);
  return { base: s.base, version, artists: [...new Set(names)], tokens: s.base.split(' ').filter((w) => w.length > 1) };
}

function artistScore(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0.5; // unknown: neutral
  let hits = 0;
  for (const x of a) if (b.some((y) => y === x || similarity(x, y) >= 0.85 || (x.length > 3 && y.includes(x)) || (y.length > 3 && x.includes(y)))) hits++;
  return Math.min(1, hits / Math.min(a.length, b.length));
}

function versionFactor(a: string, b: string): number {
  if (a === b) return 1;
  // A different version is a different record for a DJ: at best a "maybe".
  if (!a || !b) return 0.72;
  return similarity(a, b) >= 0.6 ? 0.95 : 0.72;
}

export interface MatchCandidate {
  track: Track;
  score: number;
}

export interface ImportMatch {
  index: number;
  source: ExternalTrack;
  status: 'matched' | 'maybe' | 'missing';
  track: Track | null;
  score: number;
  /** Other close candidates (best first) */
  alternatives: MatchCandidate[];
  /** Why it's "maybe" or which version differs */
  note?: string;
}

export interface ImportResult {
  playlist: ExternalPlaylist;
  matches: ImportMatch[];
  matched: number;
  maybe: number;
  missing: number;
}

export interface MatchOptions {
  /** Score needed for a sure match (default 0.86) */
  sure?: number;
  /** Score needed to suggest a possible match (default 0.62) */
  possible?: number;
}

/** Index of a library for matching many external tracks quickly. */
export class TrackMatcher {
  private prepared = new Map<string, Prepared>();
  /** Word → positions in `tracks`. */
  private postings = new Map<string, number[]>();
  /** Shared words per track for the current search, plus one (0 = not seen); cleared after each search. */
  private seen: Uint16Array;

  constructor(readonly tracks: readonly Track[]) {
    this.seen = new Uint16Array(tracks.length);
    for (const [i, t] of tracks.entries()) {
      if (t.isSample) continue;
      // Files tagged only "Artist - Title" in the title field.
      const dash = !t.artist ? /^(.+?)\s+[-–—]\s+(.+)$/.exec(clipName(t.title)) : null;
      const p = dash ? prepare(dash[2]!, splitArtists(dash[1]!)) : prepare(t.title, splitArtists(t.artist), undefined, t.remixer ? splitArtists(t.remixer) : undefined);
      if (t.remixer && !p.version && /remix|edit|rework|dub/i.test(t.title)) p.version = normaliseText(`${t.remixer} remix`);
      this.prepared.set(t.id, p);
      for (const w of new Set(p.tokens.length ? p.tokens : p.base.split(' '))) (this.postings.get(w) ?? this.postings.set(w, []).get(w)!).push(i);
    }
  }

  score(ext: ExternalTrack, t: Track): number {
    const a = prepare(ext.title, ext.artists, ext.mix, ext.remixers);
    const b = this.prepared.get(t.id);
    return b ? this.scorePrepared(a, ext, b, t) : 0;
  }

  private scorePrepared(a: Prepared, ext: ExternalTrack, b: Prepared, t: Track): number {
    const title = Math.max(similarity(a.base, b.base), a.base && b.base && (a.base.startsWith(b.base + ' ') || b.base.startsWith(a.base + ' ')) ? 0.9 : 0);
    // Local files are often titled "Artist - Title" with no artist tag.
    let artist = artistScore(a.artists, b.artists);
    if (!b.artists.length && a.artists.some((x) => normaliseText(t.title).includes(x))) artist = 1;
    let s = (0.6 * title + 0.4 * artist) * versionFactor(a.version, b.version);
    if (ext.durationSec && t.durationSec && Math.abs(ext.durationSec - t.durationSec) <= 3) s += 0.04;
    if (ext.bpm && t.bpm && Math.abs(ext.bpm - t.bpm) <= 1) s += 0.02;
    if (t.source === 'streaming') s -= 0.01; // prefer a local file when both exist
    return Math.max(0, Math.min(1, s));
  }

  candidates(ext: ExternalTrack, limit = 5): MatchCandidate[] {
    const a = prepare(ext.title, ext.artists, ext.mix, ext.remixers);
    const { seen, tracks } = this;
    const found: number[] = [];
    for (const w of a.tokens.length ? a.tokens : a.base.split(' ')) {
      for (const i of this.postings.get(w) ?? []) {
        if (!seen[i]) {
          seen[i] = 1;
          found.push(i);
        }
        seen[i]!++;
      }
    }
    // Also look through the artist's tracks, for retitled or misspelt songs.
    if (a.artists.length && found.length < 400) {
      for (const [i, t] of tracks.entries()) {
        if (seen[i] || t.isSample) continue;
        const b = this.prepared.get(t.id);
        if (b && artistScore(a.artists, b.artists) === 1) {
          seen[i] = 1;
          found.push(i);
        }
      }
    }
    // The 300 tracks sharing the most words, first found first. A common word
    // can match the whole library, so group by count instead of sorting it all.
    const byCount: Track[][] = [];
    for (const i of found) {
      const group = (byCount[seen[i]!] ??= []);
      if (group.length < 300) group.push(tracks[i]!);
      seen[i] = 0;
    }
    const pool = byCount.reverse().flat().slice(0, 300);
    return pool
      .map((t) => ({ track: t, score: this.scorePrepared(a, ext, this.prepared.get(t.id)!, t) }))
      .filter((c) => c.score > 0.3)
      .sort((x, y) => y.score - x.score)
      .slice(0, limit);
  }
}

/** Matches every track of an external playlist to the library. */
export function matchPlaylist(tracks: readonly Track[], playlist: ExternalPlaylist, opts: MatchOptions = {}): ImportResult {
  const sure = opts.sure ?? 0.86;
  const possible = opts.possible ?? 0.62;
  const matcher = new TrackMatcher(tracks);
  const used = new Set<string>();
  const matches: ImportMatch[] = playlist.tracks.map((src, index) => {
    const cands = matcher.candidates(src, 4);
    const best = cands.find((c) => !used.has(c.track.id)) ?? cands[0];
    const alternatives = cands.filter((c) => c !== best);
    if (!best || best.score < possible) return { index, source: src, status: 'missing', track: null, score: best?.score ?? 0, alternatives: cands.slice(0, 3) };
    const status = best.score >= sure ? 'matched' : 'maybe';
    if (status === 'matched') used.add(best.track.id);
    let note: string | undefined;
    if (status === 'maybe') {
      const a = splitTitle(src.title, src.mix).version;
      const b = splitTitle(best.track.title).version;
      note = a !== b ? `Different version: wanted "${a || 'original'}", you have "${b || 'original'}".` : 'Close but not certain; check artist and title.';
    }
    return { index, source: src, status, track: best.track, score: Math.round(best.score * 100) / 100, alternatives, note };
  });
  return {
    playlist,
    matches,
    matched: matches.filter((m) => m.status === 'matched').length,
    maybe: matches.filter((m) => m.status === 'maybe').length,
    missing: matches.filter((m) => m.status === 'missing').length,
  };
}

/** Where to find a missing track: store searches (nothing is bought automatically). */
export function shopLinks(t: ExternalTrack): { beatport: string; bandcamp: string; traxsource: string } {
  const q = encodeURIComponent(`${t.artists.join(' ')} ${t.title}${t.mix && !ORIGINAL.test(normaliseText(t.mix)) ? ` ${t.mix}` : ''}`.trim());
  return {
    beatport: `https://www.beatport.com/search?q=${q}`,
    bandcamp: `https://bandcamp.com/search?q=${q}`,
    traxsource: `https://www.traxsource.com/search?term=${q}`,
  };
}

/** "Artist – Title (Mix)" for display. */
export function externalLabel(t: ExternalTrack): string {
  const mix = t.mix && !ORIGINAL.test(normaliseText(t.mix)) ? ` (${t.mix})` : '';
  return `${t.artists.length ? `${t.artists.join(', ')} – ` : ''}${t.title}${mix}`;
}

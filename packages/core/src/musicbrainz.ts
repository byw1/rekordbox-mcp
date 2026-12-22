/**
 * Free tag lookup: fills in missing years, labels and genres from MusicBrainz
 * (https://musicbrainz.org, open data, no account or key).
 *
 * Privacy: off until the DJ turns it on (prefs.onlineLookup). Each lookup
 * sends one track's artist and title, nothing else: no file names, paths,
 * playlists, ids or anything about the person. RBC_ONLINE_LOOKUP=off in the
 * environment turns it off for good.
 *
 * MusicBrainz allows one request a second, so requests queue behind each
 * other and answers are remembered in cache/musicbrainz.json.
 */
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import type { EditOp } from './edits.js';
import { clipName, normaliseText, similarity, splitArtists, splitTitle, type FetchLike } from './importer.js';
import type { Track } from './library.js';
import { companionDir } from './locate.js';

export const MUSICBRAINZ_API = 'https://musicbrainz.org/ws/2';
const USER_AGENT = 'rekordbox-companion-tag-lookup/1.0';

export interface TagResult {
  /** 0–1: how sure we are it's the same recording */
  score: number;
  matched: string;
  year: number | null;
  label: string | null;
  genre: string | null;
  /** The genre describes the artist, not this record, so it's a weaker hint */
  genreFromArtist: boolean;
  release: string | null;
  /** The MusicBrainz page, so the DJ can check */
  url: string;
}

export class LookupError extends Error {}

/** Whether lookups are switched off for this computer whatever the preference says. */
export function onlineLookupBlocked(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(off|0|false)$/i.test((env.RBC_ONLINE_LOOKUP ?? '').trim());
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const quote = (s: string): string => `"${clipName(s).replace(/[\\"]/g, ' ').replace(/\s+/g, ' ').trim()}"`;

/** What to ask for: artist and title as tagged, or split out of an "Artist - Title" title. */
export function lookupTerms(t: Pick<Track, 'title' | 'artist'>): { title: string; artists: string[] } | null {
  let title = clipName(t.title.trim());
  let artist = clipName(t.artist.trim());
  if (!artist) {
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
    if (!m) return null;
    artist = m[1]!;
    title = m[2]!;
  }
  if (!title) return null;
  return { title, artists: splitArtists(artist) };
}

/** The title without its "(Extended Mix)" part, but with capitals and accents kept. */
function bareTitle(title: string): string {
  const t = clipName(title);
  return t.replace(/\s*[([][^)\]]*[)\]]/g, ' ').replace(/\s+(?:feat|ft|featuring)\.?\s.+$/i, '').replace(/\s+/g, ' ').trim() || t;
}

export function searchUrl(terms: { title: string; artists: string[] }): string {
  const q = `recording:${quote(bareTitle(terms.title))} AND artist:${quote(terms.artists[0] ?? '')}`;
  return `${MUSICBRAINZ_API}/recording?fmt=json&limit=25&query=${encodeURIComponent(q)}`;
}

const creditNames = (r: Json): string[] => (Array.isArray(r['artist-credit']) ? r['artist-credit'].map((a: Json) => String(a.name ?? a.artist?.name ?? '')) : []);
const yearOf = (d: unknown): number | null => {
  const y = Number(/^(\d{4})/.exec(String(d ?? ''))?.[1] ?? 0);
  return y >= 1900 && y <= 2100 ? y : null;
};

/** Scores a MusicBrainz recording against the track (0 = not it). */
export function scoreRecording(track: { title: string; artists: string[]; durationSec: number }, r: Json): number {
  const want = splitTitle(track.title);
  const got = splitTitle(String(r.title ?? ''));
  const title = similarity(want.base, got.base);
  if (title < 0.85) return 0;
  const a = track.artists.map(normaliseText).filter(Boolean);
  const b = creditNames(r).map(normaliseText).filter(Boolean);
  const artist = Math.max(0, ...a.flatMap((x) => b.map((y) => (x === y ? 1 : similarity(x, y)))));
  if (artist < 0.8) return 0;
  // A remix is a different record, with its own year and label. MusicBrainz sometimes names it only in the note.
  const version = got.version || (r.disambiguation ? splitTitle(`x (${String(r.disambiguation)})`).version : '');
  if (want.version !== version && similarity(want.version, version) < 0.6) return 0;
  let s = 0.55 * title + 0.35 * artist;
  const ms = Number(r.length ?? 0);
  if (ms && track.durationSec) {
    const off = Math.abs(ms / 1000 - track.durationSec);
    s += off <= 5 ? 0.1 : off <= 20 ? 0.05 : 0;
  } else s += 0.03;
  return Math.min(1, s);
}

const secondary = (rel: Json): string[] => (rel['release-group']?.['secondary-types'] ?? []).map(String);

/** Picks the release that says most about the record: the earliest official one that isn't a compilation or DJ mix. */
export function pickRelease(recordings: Json[]): Json | null {
  const all = recordings.flatMap((r) => (Array.isArray(r.releases) ? (r.releases as Json[]) : []));
  const various = (x: Json): boolean => creditNames(x).some((n) => /^various artists$/i.test(n));
  const rank = (x: Json): number => (various(x) || secondary(x).some((t) => /compilation|dj-mix|live/i.test(t)) ? 2 : 0) + (x.status && x.status !== 'Official' ? 1 : 0);
  return all.sort((x, y) => rank(x) - rank(y) || String(x.date || '9999').localeCompare(String(y.date || '9999')))[0] ?? null;
}

function topGenre(list: unknown): string | null {
  const g = (Array.isArray(list) ? (list as Json[]) : []).filter((x) => x?.name).sort((a, b) => Number(b.count ?? 0) - Number(a.count ?? 0))[0];
  if (!g) return null;
  return String(g.name).replace(/(^|[\s\-/&])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase());
}

interface CacheFile {
  version: 1;
  entries: Record<string, { at: number; result: TagResult | null }>;
}

const CACHE_DAYS = 60;
const CACHE_MAX = 5000;

export interface LookupOptions {
  fetchImpl?: FetchLike;
  /** Folder for the cache (default: the companion folder); null turns it off */
  dir?: string | null;
  /** Milliseconds between requests (MusicBrainz asks for one a second) */
  gapMs?: number;
}

export class TagLookup {
  private nextAt = 0;
  private cache: CacheFile | null = null;
  requests = 0;

  constructor(private readonly opts: LookupOptions = {}) {}

  private get file(): string | null {
    return this.opts.dir === null ? null : join(this.opts.dir ?? companionDir(), 'cache', 'musicbrainz.json');
  }

  private async load(): Promise<CacheFile> {
    if (this.cache) return this.cache;
    let c: CacheFile = { version: 1, entries: {} };
    if (this.file) {
      try {
        const raw = JSON.parse(await fsp.readFile(this.file, 'utf8')) as CacheFile;
        if (raw?.version === 1 && raw.entries && typeof raw.entries === 'object') c = raw;
      } catch {
        // no cache yet
      }
    }
    return (this.cache = c);
  }

  async save(): Promise<void> {
    if (!this.file || !this.cache) return;
    const cutoff = Date.now() - CACHE_DAYS * 86_400_000;
    const keep = Object.entries(this.cache.entries).filter(([, v]) => v.at > cutoff).sort((a, b) => b[1].at - a[1].at).slice(0, CACHE_MAX);
    this.cache.entries = Object.fromEntries(keep);
    await fsp.mkdir(join(this.file, '..'), { recursive: true }).catch(() => undefined);
    await fsp.writeFile(this.file, JSON.stringify(this.cache), { mode: 0o600 }).catch(() => undefined);
  }

  private async get(url: string): Promise<Json> {
    const fetchImpl = this.opts.fetchImpl ?? (fetch as unknown as FetchLike);
    const gap = this.opts.gapMs ?? 1100;
    for (let attempt = 0; ; attempt++) {
      const wait = this.nextAt - Date.now();
      this.nextAt = Math.max(Date.now(), this.nextAt) + gap;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.requests++;
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      } catch (e) {
        // A busy server often just doesn't answer: try once more before giving up.
        if ((e as Error).name === 'TimeoutError') {
          if (attempt < 1) continue;
          throw new LookupError('MusicBrainz is busy right now. Try again in a few minutes.');
        }
        throw new LookupError("Couldn't reach MusicBrainz. Check the internet connection and try again.");
      }
      if (res.ok) {
        try {
          return JSON.parse(await res.text()) as Json;
        } catch {
          throw new LookupError('MusicBrainz sent an answer that could not be read. Try again later.');
        }
      }
      if (res.status !== 503 && res.status !== 429) throw new LookupError(`MusicBrainz answered with an error (${res.status}). Try again later.`);
      if (attempt >= 4) throw new LookupError('MusicBrainz is busy right now. Try again in a few minutes.');
      this.nextAt = Date.now() + gap * (attempt + 2);
    }
  }

  private key(t: Pick<Track, 'title' | 'artist' | 'durationSec'>): string {
    return `${normaliseText(t.artist)}|${normaliseText(t.title)}|${Math.round(t.durationSec / 5)}`;
  }

  /** Whether a track was already looked up (and what came back, null = nothing found). */
  async cached(t: Pick<Track, 'title' | 'artist' | 'durationSec'>): Promise<{ result: TagResult | null } | null> {
    const hit = (await this.load()).entries[this.key(t)];
    return hit && Date.now() - hit.at < CACHE_DAYS * 86_400_000 ? hit : null;
  }

  async lookup(t: Pick<Track, 'title' | 'artist' | 'durationSec'>): Promise<TagResult | null> {
    const hit = await this.cached(t);
    if (hit) return hit.result;
    const result = await this.fetchTags(t);
    (await this.load()).entries[this.key(t)] = { at: Date.now(), result };
    return result;
  }

  private async fetchTags(t: Pick<Track, 'title' | 'artist' | 'durationSec'>): Promise<TagResult | null> {
    const terms = lookupTerms(t);
    if (!terms) return null;
    const found = await this.get(searchUrl(terms));
    const scored = ((found.recordings ?? []) as Json[])
      .map((r) => ({ r, s: scoreRecording({ ...terms, durationSec: t.durationSec }, r) }))
      .filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s);
    if (!scored.length) return null;
    const best = scored[0]!;
    // The same recording is often listed several times (single, album, compilation): the earliest is when it came out.
    const same = scored.filter((x) => x.s >= best.s - 0.15).map((x) => x.r);
    const years = same.map((r) => yearOf(r['first-release-date'])).filter((y): y is number => y !== null);
    const release = pickRelease(same);
    let label: string | null = null;
    let genre: string | null = null;
    let genreFromArtist = false;
    if (release?.id) {
      const d = await this.get(`${MUSICBRAINZ_API}/release/${encodeURIComponent(String(release.id))}?fmt=json&inc=labels+genres+release-groups+artist-credits`);
      const name = ((d['label-info'] ?? []) as Json[]).map((l) => l.label?.name).find(Boolean);
      if (name && !/^\[no label\]$/i.test(String(name)) && !creditNames(d).some((n) => /^various artists$/i.test(n)) && !secondary(d).some((x) => /compilation|dj-mix/i.test(x))) label = String(name);
      genre = topGenre(d['release-group']?.genres) ?? topGenre(d.genres);
      if (!genre) {
        const want = terms.artists.map(normaliseText);
        const artist = ((d['artist-credit'] ?? []) as Json[]).find((c) => want.includes(normaliseText(String(c.name ?? c.artist?.name ?? ''))));
        genre = topGenre(artist?.artist?.genres);
        genreFromArtist = !!genre;
      }
    }
    return {
      score: Math.round(best.s * 100) / 100,
      matched: `${creditNames(best.r).join(', ')} – ${String(best.r.title)}`,
      year: years.length ? Math.min(...years) : null,
      label,
      genre,
      genreFromArtist,
      release: release?.title ? String(release.title) : null,
      url: `https://musicbrainz.org/recording/${String(best.r.id)}`,
    };
  }
}

export type TagField = 'year' | 'label' | 'genre';

export const missingTags = (t: Track, fields: readonly TagField[]): TagField[] => fields.filter((f) => !t[f]);

/** The changes that fill a track's empty tags. Tags the DJ already has are never replaced. */
export function tagOps(track: Track, r: TagResult, fields: readonly TagField[], opts: { artistGenres?: boolean } = {}): EditOp[] {
  const ops: EditOp[] = [];
  const need = missingTags(track, fields);
  if (need.includes('year') && r.year) ops.push({ op: 'setYear', trackIds: [track.id], year: r.year });
  if (need.includes('label') && r.label) ops.push({ op: 'setLabel', trackIds: [track.id], label: r.label });
  if (need.includes('genre') && r.genre && (!r.genreFromArtist || opts.artistGenres)) ops.push({ op: 'setGenre', trackIds: [track.id], genre: r.genre });
  return ops;
}

/**
 * Natural-language library queries: "dark techno 124-128, 8A, never played out,
 * 4+ stars, added this year" → filters → tracks, plus a plain-English account
 * of how the words were understood (and which were ignored).
 *
 * Deterministic and offline: no model call, just a small grammar over the
 * words DJs actually use, matched against the library's own genres, My Tags,
 * artists, labels and playlists.
 */
import { DjBrain, genreClass, matchedBpm } from './dj.js';
import { camelotCode, compatibleKeys, parseKey } from './keys.js';
import { normalise, toPublic, type PublicTrack, type RekordboxLibrary, type Track } from './library.js';

export interface NaturalFilters {
  bpmMin?: number;
  bpmMax?: number;
  keys?: string[];
  /** A = minor ("dark"), B = major ("uplifting") */
  scale?: 'A' | 'B';
  energyMin?: number;
  energyMax?: number;
  genres?: string[];
  myTags?: string[];
  artists?: string[];
  labels?: string[];
  playlist?: string;
  notInPlaylist?: boolean;
  /** Never played in a recorded gig (history) */
  neverPlayedOut?: boolean;
  playedOut?: boolean;
  /** Not played out since this date (YYYY-MM-DD) */
  notPlayedSince?: string;
  ratingMin?: number;
  unrated?: boolean;
  addedAfter?: string;
  addedBefore?: string;
  yearMin?: number;
  yearMax?: number;
  minutesMin?: number;
  minutesMax?: number;
  color?: string;
  vocal?: boolean;
  text?: string[];
  sort?: 'newest' | 'oldest' | 'rating' | 'plays' | 'bpm' | 'bpm-desc' | 'energy' | 'random' | 'relevance';
  limit?: number;
}

export interface NaturalQueryResult {
  query: string;
  understood: string[];
  ignored: string[];
  filters: NaturalFilters;
  total: number;
  tracks: PublicTrack[];
}

const COLOURS = ['pink', 'red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple'];
const STOP = new Set(
  'a an the and or with some any me my i give find show get list tracks track songs song tunes tune music that are is in of for to from by on all which who what please something stuff like vibe vibes vibey style kind type ones one bit very really mix mixes set sets want need play playing can you'.split(
    ' ',
  ),
);

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function minus(today: Date, days: number): string {
  return iso(new Date(today.getTime() - days * 86_400_000));
}

const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };

/** Parses the words into filters. Exposed for tests; `runNaturalQuery` uses it. */
export function parseNaturalQuery(input: string, vocab: { genres: string[]; myTags: string[]; artists: string[]; labels: string[]; playlists: string[] }, today = new Date()): { filters: NaturalFilters; understood: string[]; ignored: string[] } {
  const f: NaturalFilters = {};
  const understood: string[] = [];
  let s = ` ${normalise(input).replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/–|—/g, '-')} `;
  const take = (re: RegExp, fn: (m: RegExpExecArray) => string | null | void): void => {
    let m: RegExpExecArray | null;
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    while ((m = g.exec(s))) {
      const said = fn(m);
      if (said === null) continue;
      if (said) understood.push(said);
      s = s.slice(0, m.index) + ' '.repeat(m[0].length) + s.slice(m.index + m[0].length);
      g.lastIndex = m.index + m[0].length;
    }
  };

  // Quoted phrases are free text.
  take(/"([^"]+)"/, (m) => {
    (f.text ??= []).push(m[1]!);
    return `contains "${m[1]}"`;
  });

  // Limits and sorting
  take(/\b(?:top|first|best)\s+(\d{1,3})\b|\b(\d{1,3})\s+(?:tracks|songs|tunes)\b/i, (m) => {
    f.limit = Number(m[1] ?? m[2]);
    return `at most ${f.limit} tracks`;
  });
  take(/\b(newest|latest|most recent(?:ly added)?|recently added|fresh)\b/i, () => {
    f.sort = 'newest';
    return 'newest first';
  });
  take(/\b(oldest|longest in (?:the|my) library)\b/i, () => {
    f.sort = 'oldest';
    return 'oldest first';
  });
  take(/\b(most played|played the most|my go-?tos?|go to tracks)\b/i, () => {
    f.sort = 'plays';
    return 'most played first';
  });
  take(/\b(highest rated|best rated|top rated)\b/i, () => {
    f.sort = 'rating';
    return 'highest rated first';
  });
  take(/\b(random|shuffle[d]?|surprise me)\b/i, () => {
    f.sort = 'random';
    return 'in random order';
  });
  take(/\b(fastest|slowest)\b/i, (m) => {
    f.sort = m[1]!.toLowerCase() === 'fastest' ? 'bpm-desc' : 'bpm';
    return `${m[1]!.toLowerCase()} first`;
  });

  // Play history
  take(/\bnot played (?:in|for) (?:the last |over )?(\d+|a|an|one|two|three|six)\s*(day|week|month|year)s?\b/i, (m) => {
    const n = { a: 1, an: 1, one: 1, two: 2, three: 3, six: 6 }[m[1]!.toLowerCase()] ?? Number(m[1]);
    f.notPlayedSince = minus(today, n * UNIT_DAYS[m[2]!.toLowerCase()]!);
    return `not played out since ${f.notPlayedSince}`;
  });
  take(/\b(never|not yet|haven'?t|have not|not)\s+(?:been\s+)?played(?:\s+(?:out|live|at (?:a |any )?gigs?|in (?:a |any )?sets?))?\b|\bunplayed\b|\bnever (?:dropped|used)\b/i, () => {
    f.neverPlayedOut = true;
    return 'never played out at a gig';
  });
  take(/\b(played out|played live|from my gigs|i'?ve played|crowd[- ]tested|proven)\b/i, () => {
    f.playedOut = true;
    return 'played out before';
  });

  // Ratings
  take(/\b([1-5])\s*\+?\s*stars?\s*(\+|or (?:more|better|above))?|\b([1-5])\s*★\+?|\bat least ([1-5]) stars?\b/i, (m) => {
    f.ratingMin = Number(m[1] ?? m[3] ?? m[4]);
    return `rated ${f.ratingMin}★ or more`;
  });
  take(/\b(unrated|no rating|not rated)\b/i, () => {
    f.unrated = true;
    return 'unrated';
  });
  take(/\b(favou?rites?|faves|top[- ]rated|best)\b/i, () => {
    f.ratingMin ??= 4;
    return 'rated 4★ or more';
  });

  // BPM
  take(/\b(\d{2,3}(?:\.\d+)?)\s*(?:-|to|–|and)\s*(\d{2,3}(?:\.\d+)?)\s*(?:bpm)?\b/i, (m) => {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a < 50 || b > 220 || a >= b) return null;
    f.bpmMin = a;
    f.bpmMax = b;
    return `${a}–${b} BPM`;
  });
  take(/\b(?:around|about|~|roughly|near)\s*(\d{2,3})\s*(?:bpm)?\b|\b(\d{2,3})\s*bpm\b/i, (m) => {
    const n = Number(m[1] ?? m[2]);
    if (n < 50 || n > 220) return null;
    const exact = !m[1];
    f.bpmMin = exact ? n - 1 : n - 3;
    f.bpmMax = exact ? n + 1 : n + 3;
    return `${f.bpmMin}–${f.bpmMax} BPM`;
  });
  take(/\b(?:over|above|faster than|at least|more than)\s*(\d{2,3})\s*(?:bpm)?\b/i, (m) => {
    f.bpmMin = Number(m[1]);
    return `${f.bpmMin}+ BPM`;
  });
  take(/\b(?:under|below|slower than|at most|less than)\s*(\d{2,3})\s*(?:bpm)\b/i, (m) => {
    f.bpmMax = Number(m[1]);
    return `up to ${f.bpmMax} BPM`;
  });

  // Length
  take(/\b(?:under|shorter than|less than)\s*(\d{1,2})\s*(?:min(?:ute)?s?)\b/i, (m) => {
    f.minutesMax = Number(m[1]);
    return `shorter than ${m[1]} minutes`;
  });
  take(/\b(?:over|longer than|more than)\s*(\d{1,2})\s*(?:min(?:ute)?s?)\b/i, (m) => {
    f.minutesMin = Number(m[1]);
    return `longer than ${m[1]} minutes`;
  });
  take(/\b(radio edits?|short ones?|short tracks?)\b/i, () => {
    f.minutesMax = 4.5;
    return 'short (under 4½ minutes)';
  });
  take(/\b(extended(?: mix(?:es)?)?|long ones?|long tracks?)\b/i, () => {
    f.minutesMin = 6;
    return 'long (6+ minutes)';
  });

  // Keys
  take(/\b(?:compatible with|mixes? (?:well )?with|in key with|harmonic with)\s+(1[0-2]|[1-9])\s*([ABab])\b/i, (m) => {
    const k = parseKey(`${m[1]}${m[2]}`);
    if (!k) return null;
    f.keys = [...new Set([k, ...compatibleKeys(k)].map((x) => camelotCode(x)!))];
    return `keys that mix with ${camelotCode(k)} (${f.keys.join(', ')})`;
  });
  take(/(?:^|[\s,(])(1[0-2]|[1-9])([ABab])(?=$|[\s,).])/, (m) => {
    (f.keys ??= []).push(`${m[1]}${m[2]!.toUpperCase()}`);
    return `in ${m[1]}${m[2]!.toUpperCase()}`;
  });
  take(/\b(?:in\s+)?([A-G])\s?(#|b|sharp|flat)?\s+(minor|major)\b/i, (m) => {
    const acc = m[2] ? (/^(#|sharp)$/i.test(m[2]) ? '#' : 'b') : '';
    const k = camelotCode(parseKey(`${m[1]!.toUpperCase()}${acc}${m[3]!.toLowerCase() === 'minor' ? 'm' : ''}`));
    if (!k) return null;
    (f.keys ??= []).push(k);
    return `in ${m[1]!.toUpperCase()}${acc} ${m[3]!.toLowerCase()} (${k})`;
  });
  take(/\b(minor key|in minor)\b/i, () => {
    f.scale = 'A';
    return 'minor keys';
  });
  take(/\b(major key|in major)\b/i, () => {
    f.scale = 'B';
    return 'major keys';
  });

  // Energy and mood
  take(/\benergy\s*(?:level\s*)?(10|[1-9])\s*(\+|or (?:more|higher|above))?(?:\s*-\s*(10|[1-9]))?/i, (m) => {
    f.energyMin = Number(m[1]);
    if (m[3]) f.energyMax = Number(m[3]);
    else if (!m[2]) f.energyMax = Number(m[1]) + 0.9;
    return f.energyMax ? `energy ${f.energyMin}–${Math.floor(f.energyMax)}` : `energy ${f.energyMin}+`;
  });
  take(/\b(peak[- ]time|bangers?|weapons?|high[- ]energy|hard[- ]hitting|big room|hands up)\b/i, () => {
    f.energyMin = 7.5;
    return 'high energy (7.5+)';
  });
  take(/\b(warm[- ]?up|chill(?:ed|y)?|low[- ]energy|mellow|laid[- ]back|easy|dinner|lounge|sunset|opening)\b/i, () => {
    f.energyMax = 4.5;
    return 'low energy (up to 4.5)';
  });
  take(/\b(groovy|driving|mid[- ]energy|rolling)\b/i, () => {
    f.energyMin = 5;
    f.energyMax = 7.5;
    return 'mid energy (5–7.5)';
  });
  take(/\b(dark|moody|brooding|melancholic|sad|hypnotic|sinister)\b/i, (m) => {
    f.scale = 'A';
    return `${m[1]!.toLowerCase()} (minor keys)`;
  });
  take(/\b(uplifting|happy|euphoric|bright|feel[- ]good|sunny|joyful)\b/i, (m) => {
    f.scale = 'B';
    return `${m[1]!.toLowerCase()} (major keys)`;
  });
  take(/\b(vocals?|vocal tracks?|with vocals|singing)\b/i, () => {
    f.vocal = true;
    return 'with vocals';
  });
  take(/\b(instrumentals?|no vocals?|without vocals)\b/i, () => {
    f.vocal = false;
    return 'instrumental';
  });

  // Dates
  take(/\badded\s+(today|this week|this month|this year|last month|last year|recently)\b/i, (m) => {
    const w = m[1]!.toLowerCase();
    const y = today.getUTCFullYear();
    if (w === 'today') f.addedAfter = iso(today);
    else if (w === 'this week') f.addedAfter = minus(today, 7);
    else if (w === 'this month') f.addedAfter = `${iso(today).slice(0, 7)}-01`;
    else if (w === 'this year') f.addedAfter = `${y}-01-01`;
    else if (w === 'last year') {
      f.addedAfter = `${y - 1}-01-01`;
      f.addedBefore = `${y - 1}-12-31`;
    } else if (w === 'last month') {
      const d = new Date(Date.UTC(y, today.getUTCMonth() - 1, 1));
      f.addedAfter = iso(d);
      f.addedBefore = minus(new Date(Date.UTC(y, today.getUTCMonth(), 1)), 1);
    } else f.addedAfter = minus(today, 60);
    return `added ${w}`;
  });
  take(/\badded\s+(?:in\s+)?((?:19|20)\d{2})\b/i, (m) => {
    f.addedAfter = `${m[1]}-01-01`;
    f.addedBefore = `${m[1]}-12-31`;
    return `added in ${m[1]}`;
  });
  take(/\badded (?:in )?the last (\d+)\s*(day|week|month|year)s?\b/i, (m) => {
    f.addedAfter = minus(today, Number(m[1]) * UNIT_DAYS[m[2]!.toLowerCase()]!);
    return `added since ${f.addedAfter}`;
  });
  take(/\b(new|newly added|new ones|new music)\b/i, () => {
    f.addedAfter ??= minus(today, 60);
    return 'added in the last 60 days';
  });
  take(/\b(?:the\s+)?'?((?:19|20)?\d0)'?s\b/i, (m) => {
    let d = Number(m[1]);
    if (d < 100) d += d >= 30 ? 1900 : 2000;
    if (d < 1940 || d > 2030) return null;
    f.yearMin = d;
    f.yearMax = d + 9;
    return `released in the ${d}s`;
  });
  take(/\b(?:released\s+(?:in\s+)?|from\s+)((?:19|20)\d{2})\b/i, (m) => {
    f.yearMin = f.yearMax = Number(m[1]);
    return `released in ${m[1]}`;
  });
  take(/\b(classics?|old school|oldies)\b/i, () => {
    f.yearMax ??= today.getUTCFullYear() - 10;
    return `released ${f.yearMax} or earlier`;
  });

  // Colour
  take(new RegExp(`\\b(${COLOURS.join('|')})\\s*(?:colou?red|colou?r|tagged|label(?:led)?)?\\b`, 'i'), (m) => {
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 12).toLowerCase();
    const before = s.slice(Math.max(0, m.index - 8), m.index).toLowerCase();
    if (!/colou?r/.test(m[0]) && !/colou?r|tagged/.test(before) && !/^\s*(tracks|ones|songs)/.test(after)) return null;
    f.color = m[1]!.toLowerCase();
    return `coloured ${f.color}`;
  });

  // Playlists
  take(/\b(?:not|isn'?t|aren'?t) in any playlists?\b|\bin no playlists?\b|\bunsorted\b|\borphans?\b/i, () => {
    f.notInPlaylist = true;
    return 'not in any playlist';
  });
  take(/\b(?:in|from)\s+(?:my\s+)?(?:playlist|crate|folder)\s+"?([^",]+?)"?(?=\s*(?:,|$|\band\b|\bwith\b))/i, (m) => {
    const name = m[1]!.trim();
    const hit = vocab.playlists.find((p) => normalise(p) === normalise(name));
    if (!hit) return null;
    f.playlist = hit;
    return `in playlist "${hit}"`;
  });

  // Library vocabulary: longest names first so "deep tech house" beats "house".
  const vocabMatch = (names: string[], kind: 'genres' | 'myTags' | 'artists' | 'labels', say: (n: string) => string, prefix = ''): void => {
    const sorted = [...new Set(names.filter((n) => n.trim().length >= 3))].sort((a, b) => b.length - a.length);
    for (const name of sorted) {
      const esc = normalise(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s-]+');
      const re = new RegExp(`(?:^|[\\s,(])${prefix}${esc}(?=$|[\\s,).])`, 'i');
      const m = re.exec(s);
      if (!m) continue;
      (f[kind] ??= []).push(name);
      understood.push(say(name));
      s = s.slice(0, m.index) + ' '.repeat(m[0].length) + s.slice(m.index + m[0].length);
    }
  };
  vocabMatch(vocab.artists, 'artists', (n) => `by ${n}`, '(?:by|from)\\s+');
  vocabMatch(vocab.labels, 'labels', (n) => `on ${n}`, '(?:on|label)\\s+');
  vocabMatch(vocab.myTags, 'myTags', (n) => `tagged ${n}`);
  vocabMatch(vocab.genres, 'genres', (n) => `genre ${n}`);
  // Genre families the library doesn't spell exactly ("dnb", "techno").
  take(/\b(dnb|d&b|drum (?:and|&|n) bass|jungle|techno|tech ?house|house|deep house|trance|garage|breaks|disco|afro(?: house)?|amapiano|dubstep|hip[- ]?hop|r&b|downtempo|ambient|minimal|progressive|melodic techno)\b/i, (m) => {
    const fam = genreClass(m[1]!);
    if (!fam) return null;
    (f.genres ??= []).push(`~${fam.name}`);
    return `${fam.name} (genre family)`;
  });

  const rest = s
    .split(/[\s,;.!?]+/)
    .map((w) => w.trim())
    .filter((w) => w && !STOP.has(w.toLowerCase()) && !/^(bpm|and|but|not|only|also|tracks?|stars?)$/i.test(w));
  if (rest.length) f.text = [...(f.text ?? []), ...rest];
  return { filters: f, understood, ignored: [] };
}

function inRange(v: number, lo?: number, hi?: number): boolean {
  return (lo === undefined || v >= lo) && (hi === undefined || v <= hi);
}

/** Runs a natural-language query against the library. */
export function runNaturalQuery(lib: RekordboxLibrary, input: string, opts: { limit?: number; today?: Date } = {}): NaturalQueryResult {
  const all = lib.allTracks().filter((t) => !t.isSample);
  const today = opts.today ?? new Date();
  const uniq = (a: string[]) => [...new Set(a.filter(Boolean))];
  const vocab = {
    genres: uniq(all.map((t) => t.genre)),
    myTags: uniq(all.flatMap((t) => t.myTags)),
    artists: uniq(all.map((t) => t.artist)).filter((a) => a.length >= 3),
    labels: uniq(all.map((t) => t.label)),
    playlists: uniq(lib.playlistList().filter((p) => p.kind !== 'folder').map((p) => p.name)),
  };
  const { filters: f, understood } = parseNaturalQuery(input, vocab, today);
  const brain = DjBrain.for(lib);
  const playlistIds = f.playlist ? new Set(lib.playlistTracks(lib.findPlaylist(f.playlist)?.id ?? '').map((t) => t.id)) : null;
  const inAny = f.notInPlaylist ? new Set(lib.playlistList().filter((p) => p.kind === 'playlist').flatMap((p) => lib.playlistTracks(p.id).map((t) => t.id))) : null;
  const vocalRe = /\b(vocal|vox|feat\.?|ft\.?|featuring|sings?|singer|acapella)\b/i;
  const instRe = /\b(instrumental|dub|tool|inst)\b/i;

  const fieldMatch = (t: Track, wanted: string[] | undefined, value: (t: Track) => string[]): boolean => {
    if (!wanted?.length) return true;
    const have = value(t).map(normalise);
    return wanted.some((w) => (w.startsWith('~') ? genreClass(t.genre)?.name === w.slice(1) : have.includes(normalise(w))));
  };

  let ignoredText: string[] = [];
  const run = (useText: boolean): Track[] =>
    all.filter((t) => {
      if (f.bpmMin !== undefined || f.bpmMax !== undefined) {
        const target = ((f.bpmMin ?? f.bpmMax!) + (f.bpmMax ?? f.bpmMin!)) / 2;
        if (!t.bpm || !inRange(matchedBpm(target, t.bpm), f.bpmMin, f.bpmMax)) return false;
      }
      if (f.keys?.length && !f.keys.includes(t.camelot ?? '')) return false;
      if (f.scale && !t.camelot?.endsWith(f.scale)) return false;
      if (f.energyMin !== undefined || f.energyMax !== undefined) {
        if (!inRange(brain.energy(t).level, f.energyMin, f.energyMax)) return false;
      }
      if (!fieldMatch(t, f.genres, (x) => [x.genre])) return false;
      if (!fieldMatch(t, f.myTags, (x) => x.myTags)) return false;
      if (!fieldMatch(t, f.artists, (x) => [x.artist, x.remixer])) return false;
      if (!fieldMatch(t, f.labels, (x) => [x.label])) return false;
      if (playlistIds && !playlistIds.has(t.id)) return false;
      if (inAny && inAny.has(t.id)) return false;
      if (f.neverPlayedOut && brain.sessionsPlayed(t.id) > 0) return false;
      if (f.playedOut && brain.sessionsPlayed(t.id) === 0) return false;
      if (f.notPlayedSince && (brain.lastPlayed(t.id) ?? '') >= f.notPlayedSince) return false;
      if (f.ratingMin !== undefined && t.rating < f.ratingMin) return false;
      if (f.unrated && t.rating > 0) return false;
      if (f.addedAfter && (t.dateAdded ?? '') < f.addedAfter) return false;
      if (f.addedBefore && (!t.dateAdded || t.dateAdded > f.addedBefore)) return false;
      if ((f.yearMin !== undefined || f.yearMax !== undefined) && (!t.year || !inRange(t.year, f.yearMin, f.yearMax))) return false;
      if (!inRange(t.durationSec / 60, f.minutesMin, f.minutesMax)) return false;
      if (f.color && normalise(t.color ?? '') !== f.color) return false;
      if (f.vocal === true && !vocalRe.test(`${t.title} ${t.comment} ${t.myTags.join(' ')}`)) return false;
      if (f.vocal === false && (vocalRe.test(t.title) || !instRe.test(`${t.title} ${t.comment} ${t.myTags.join(' ')}`))) return false;
      if (useText && f.text?.length) {
        for (const w of f.text) if (!t._text.includes(normalise(w))) return false;
      }
      return true;
    });

  let hits = run(true);
  // Words we couldn't place that also match nothing are reported, not enforced.
  if (!hits.length && f.text?.length) {
    const base = run(false);
    const keep = f.text.filter((w) => base.some((t) => t._text.includes(normalise(w))));
    ignoredText = f.text.filter((w) => !keep.includes(w));
    f.text = keep.length ? keep : undefined;
    hits = run(true);
  }
  if (f.text?.length) understood.push(`matching ${f.text.map((w) => `"${w}"`).join(' ')}`);

  const sorters: Record<NonNullable<NaturalFilters['sort']>, (a: Track, b: Track) => number> = {
    newest: (a, b) => (b.dateAdded ?? '').localeCompare(a.dateAdded ?? ''),
    oldest: (a, b) => (a.dateAdded ?? '').localeCompare(b.dateAdded ?? ''),
    rating: (a, b) => b.rating - a.rating || b.playCount - a.playCount,
    plays: (a, b) => brain.sessionsPlayed(b.id) - brain.sessionsPlayed(a.id) || b.playCount - a.playCount,
    bpm: (a, b) => a.bpm - b.bpm,
    'bpm-desc': (a, b) => b.bpm - a.bpm,
    energy: (a, b) => brain.energy(b).level - brain.energy(a).level,
    random: () => Math.random() - 0.5,
    relevance: (a, b) => b.rating - a.rating || (b.dateAdded ?? '').localeCompare(a.dateAdded ?? ''),
  };
  hits.sort(sorters[f.sort ?? 'relevance']);
  const limit = Math.min(f.limit ?? opts.limit ?? 25, 200);
  return { query: input, understood, ignored: ignoredText, filters: f, total: hits.length, tracks: hits.slice(0, limit).map(toPublic) };
}

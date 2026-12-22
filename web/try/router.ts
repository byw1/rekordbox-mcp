/**
 * Turns a typed question into a tool call for the live demo. There is no AI on
 * the page: in a real AI app the model picks the tool, here a few word rules
 * do. Anything the rules don't recognise becomes a plain-English track search.
 */
export interface Step {
  tool: string;
  args: Record<string, unknown>;
}

export type Route =
  /** Call one tool. */
  | { kind: 'tool'; step: Step }
  /** Find tracks (or use the ones on screen), then preview a new playlist. */
  | { kind: 'playlist'; name: string; query: string | null; count: number }
  /** Look for duplicates and missing files; `merge` previews folding duplicates together. */
  | { kind: 'health'; merge: boolean }
  /** Something the demo can't do in a browser tab. */
  | { kind: 'say'; text: string };

export interface RouteContext {
  /** Ids of the tracks in the last answer, in order. */
  trackIds: string[];
  /** Genre names in the library. */
  genres: string[];
  /** Playlist names in the library. */
  playlists: string[];
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30 };
const NUM = `\\d+|${Object.keys(NUMBER_WORDS).join('|')}`;

const toNumber = (s: string): number => NUMBER_WORDS[s.toLowerCase()] ?? Number(s);
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const tool = (name: string, args: Record<string, unknown> = {}): Route => ({ kind: 'tool', step: { tool: name, args } });
const strip = (s: string): string => s.replace(/^["“'\s]+|["”'\s?.!]+$/g, '');

/** "this", "it", "the last track I played": not the name of a track. */
const isPointer = (s: string): boolean => /^(this|it|that|this (one|track|song)|that (one|track|song)|(the |my )?last( (track|song|one))?( (that )?i played)?|what'?s playing|now)?$/i.test(s);

function longest(q: string, names: string[]): string | undefined {
  const low = q.toLowerCase();
  return names.filter((n) => low.includes(n.toLowerCase())).sort((a, b) => b.length - a.length)[0];
}

export function minutesIn(q: string): number | undefined {
  const hm = new RegExp(`\\b(\\d+(?:\\.\\d+)?|an|a|one|two|three|four|five|six)(?: |-)?(hours?|hrs?|h)\\b( and a half)?`, 'i').exec(q);
  if (hm) {
    const n = /^an?$/i.test(hm[1]!) ? 1 : toNumber(hm[1]!);
    return clamp(Math.round((n + (hm[3] ? 0.5 : 0)) * 60), 5, 600);
  }
  const m = /\b(\d+)(?: |-)?(minutes?|mins?|m)\b/i.exec(q);
  return m ? clamp(Number(m[1]), 5, 600) : undefined;
}

function buildSet(q: string, ctx: RouteContext): Route {
  const args: Record<string, unknown> = {};
  const minutes = minutesIn(q);
  const count = new RegExp(`\\b(${NUM})(?: |-)?(?:tracks?|songs?)\\b`, 'i').exec(q);
  if (minutes) args.durationMin = minutes;
  else if (count) args.length = clamp(toNumber(count[1]!), 2, 80);
  else args.durationMin = 60;
  const venue = /\b(club|bar|wedding|festival|corporate|rooftop|radio)\b/i.exec(q) ?? /\b(after ?hours)\b/i.exec(q);
  if (venue) args.venue = venue[1]!.toLowerCase().replace(' ', '');
  const shape = /warm.?up|opening/i.test(q) ? 'warmup' : /\bpeak/i.test(q) ? 'peak' : /clos(ing|er)/i.test(q) ? 'closing' : /all night|full night|journey/i.test(q) ? 'journey' : /waves|roller/i.test(q) ? 'rollercoaster' : undefined;
  if (shape) args.shape = shape;
  if (/like (my )?last (gig|set|night)/i.test(q)) args.like = 'last';
  const genre = longest(q, ctx.genres);
  if (genre) args.genre = genre;
  const bpm = /\b(\d{2,3})\s*(?:-|–|to)\s*(\d{2,3})\b/.exec(q);
  if (bpm && Number(bpm[1]) >= 60 && Number(bpm[2]) >= 60) {
    args.bpmStart = Number(bpm[1]);
    args.bpmEnd = Number(bpm[2]);
  }
  args.name = shape === 'warmup' ? 'Warm-up' : shape === 'peak' ? 'Peak time' : shape === 'closing' ? 'Closing set' : 'New set';
  return tool('build_set', args);
}

function makePlaylist(q: string): Route {
  const quoted = /["“]([^"”]+)["”]/.exec(q);
  const named = /\b(?:called|named)\s+(.+?)(?=\s+(?:with|from|of|using|containing)\b|[,.?!]|$)/i.exec(q);
  const name = strip(quoted?.[1] ?? named?.[1] ?? 'My new playlist');
  const rest = /\b(?:with|of|from|using|containing)\s+(.+)$/i.exec(q.replace(quoted?.[0] ?? '\0', '').replace(named?.[0] ?? '\0', ''))?.[1] ?? '';
  const n = new RegExp(`^(?:(?:my|the|some) )?(?:(?:best|top) )?(${NUM})\\b(?!\\s*(?:-|–|\\+|bpm|stars?))`, 'i').exec(rest);
  const query = strip(rest.slice(n?.[0].length ?? 0).replace(/\b(tracks?|songs?|tunes?)\b/gi, '').replace(/\s+/g, ' '));
  const pointer = !query || /^(these|those|them|this|that|it)\b/i.test(query);
  return { kind: 'playlist', name, query: pointer ? null : query, count: n ? clamp(toNumber(n[1]!), 1, 100) : pointer ? 100 : 10 };
}

/** Works out what a question is asking for. */
export function route(question: string, ctx: RouteContext): Route {
  const q = question.trim().replace(/\s+/g, ' ');
  const low = q.toLowerCase();

  if (/\b(usb|stick|cdj)\b/.test(low)) return { kind: 'say', text: 'Exporting a USB stick for CDJs needs a real drive, so it only works in the installed version.' };
  if (/stream ?deck/.test(low)) return { kind: 'say', text: 'The Stream Deck plugin needs a Stream Deck, so it is not part of this page. It is a separate free download.' };

  if (/\bundo\b|put it back|revert/.test(low)) return tool('undo_library_edit');
  if (/(edit|change|undo) history|what did you change/.test(low)) return tool('edit_history');
  if (/\b(make|create|save|start|new)\b.*\bplaylist\b/.test(low)) return makePlaylist(q);

  if (/duplicate|missing|health|clean ?up|tidy|broken|messy|mess\b/.test(low)) return { kind: 'health', merge: /\b(merge|fix|fold|combine|remove|delete)\b/.test(low) };

  const pair = /^.*?\b(?:mix|transition|get|go|blend)\b.*?\b(?:from\s+)?["“]?(.+?)["”]?\s+(?:into|to)\s+["“]?(.+?)["”]?[?.!]*$/i.exec(q);
  if (/transition|\bmix points?\b|how (do|should|can) i mix|plan the mix/.test(low)) {
    if (pair && / - | – /.test(pair[1]!) && / - | – /.test(pair[2]!)) return tool('plan_transitions', { from: strip(pair[1]!), to: strip(pair[2]!), explain: /why|explain|teach/.test(low) });
    if (ctx.trackIds.length >= 2) return tool('plan_transitions', { trackIds: ctx.trackIds.slice(0, 20), explain: /why|explain|teach/.test(low) });
    return buildSet(q, ctx);
  }

  if (/\b(build|plan|make|create|give me|put together)\b.*\b(set|mix|warm.?up)\b/.test(low) || /\b(minute|hour|track)\b.*\bset\b/.test(low)) return buildSet(q, ctx);

  if (/how (have|has|did) my (sets?|sound|taste|style)|over time|evolv|timeline/.test(low)) return tool('set_history');
  if (/(last|latest|previous|recent) (gig|set|night|session)|last (friday|saturday|weekend)|recap/.test(low)) return tool('gig_insights', { session: 'last', ...(/recap|card|share/.test(low) ? { card: true } : {}) });
  if (/\bgigs\b|habits|insights|go.?to tracks|do i (always|usually|often)/.test(low)) return tool('gig_insights');

  const similar = /\b(?:sounds? like|similar to|sound.?alikes? (?:of|for|to))\s+(.+)$/i.exec(q);
  if (similar) return tool('similar_tracks', { track: isPointer(strip(similar[1]!)) ? (ctx.trackIds[0] ?? 'last') : strip(similar[1]!), limit: 10 });

  if (/what (should|do|can|could) i (play|mix)|play next|next track|mix(es)? (well )?(with|after|into)|goes (well )?with|what'?s next/.test(low)) {
    const after = /\b(?:after|with|into|follow(?:ing)?)\s+(.+)$/i.exec(q);
    const name = after ? strip(after[1]!) : '';
    const energy = /energy up|lift|harder|bigger|raise/.test(low) ? 'up' : /energy down|calm|cool (it )?down|softer|lower/.test(low) ? 'down' : undefined;
    return tool('suggest_next_tracks', { track: isPointer(name) ? 'last' : name, limit: 8, ...(energy ? { energy } : {}) });
  }

  if (/deep cuts|forgotten|dig\b|crate|haven'?t played/.test(low)) return tool('smart_crates');

  const about = /^(?:show me|tell me about|details (?:of|for|on)|open|what key is|what bpm is)\s+(?:the track\s+)?(.+ [-–] .+?)(?: in)?[?.!]*$/i.exec(q);
  if (about) return tool('get_track', { track: strip(about[1]!) });

  if (/playlist/.test(low)) {
    const name = longest(q, ctx.playlists);
    if (name) return tool('get_playlist', { playlist: name });
  }
  if (/overview|my library|how many tracks|what'?s in (here|this)|summary|get started|help|what can you do/.test(low)) return tool('library_overview');

  return tool('find_tracks', { query: strip(q.replace(/^(please )?(can you )?(find|show|search|get|give)( for)?( me)?\s+/i, '')) || q, limit: 25 });
}

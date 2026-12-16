/**
 * Power tools: natural-language queries, sound-alike search, misanalysis
 * checks, stems and loops, live "now playing", and MCP resources and prompts
 * that turn common jobs ("prep my Friday gig") into one guided flow.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { ResourceTemplate } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import {
  checkAnalysis,
  mashupPairs,
  nowPlaying,
  runNaturalQuery,
  similarTracks,
  stemKind,
  stemSections,
  stemVersions,
  toPublic,
  trackBands,
  trackFeatures,
  trackLoops,
  type CheckKind,
  type PlaylistNode,
  type RekordboxLibrary,
} from '@rekordbox-companion/core';
import type { DjToolContext } from './dj-tools.js';

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const live = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const trackRef = z.string().describe('Track id, or text like "Artist - Title" to look it up ("now" = what is playing)');

function mmss(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function label(t: { artist: string; title: string }): string {
  return t.artist ? `${t.artist} – ${t.title}` : t.title;
}

const CHECK_KINDS = ['bpm-octave', 'bpm-fraction', 'bpm-tag-mismatch', 'key-missing', 'key-tag-mismatch', 'grid-drift', 'grid-bpm-mismatch', 'not-analysed'] as const;

export function registerPowerTools(server: McpServer, ctx: DjToolContext, getLibrary: () => Promise<RekordboxLibrary>): void {
  const { withLibrary, ok, fail, brief, uiMeta } = ctx;

  const resolve = (lib: RekordboxLibrary, ref: string) => {
    if (/^(now|current|playing|last)$/i.test(ref.trim())) return lib.lastPlayed()?.track;
    return ctx.resolveTrack(lib, ref);
  };

  // ---------------------------------------------------------------- find_tracks
  registerAppTool(
    server,
    'find_tracks',
    {
      title: 'Find tracks (plain English)',
      description:
        'One-shot natural-language search over the library, e.g. "dark techno 124-128, 8A, never played out, 4+ stars, added this year". ' +
        'Understands BPM ranges, Camelot/classic keys ("compatible with 8A"), energy ("peak time", "energy 7+", "warm-up"), mood (dark = minor, uplifting = major), ' +
        'gig history ("never played out", "not played in 6 months", "played out"), ratings, colours, date added, release decade, length, vocals, playlists ("not in any playlist"), ' +
        'and the library\'s own genres, My Tags, artists ("by …") and labels ("on …"). Returns how the words were understood, so tell the user if something was ignored. ' +
        'Prefer this over search_tracks for anything a DJ would say out loud.',
      inputSchema: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(200).optional() }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async ({ query, limit }) =>
      withLibrary((lib) => {
        const r = runNaturalQuery(lib, query, { limit });
        const model = {
          understood: r.understood,
          ignoredWords: r.ignored.length ? r.ignored : undefined,
          total: r.total,
          tracks: r.tracks.map(brief),
          ...(r.total > r.tracks.length ? { note: `Showing ${r.tracks.length} of ${r.total}.` } : {}),
          ...(r.total === 0 ? { tip: 'Nothing matched every condition. Try dropping one (e.g. the key or the date) or widening the BPM range.' } : {}),
        };
        return ok(model, { view: 'tracks', title: query, subtitle: r.understood.join(' · '), total: r.total, tracks: r.tracks });
      }),
  );

  // -------------------------------------------------------------- similar_tracks
  registerAppTool(
    server,
    'similar_tracks',
    {
      title: 'Tracks that sound like this',
      description:
        "Finds tracks that SOUND like a seed track, using Rekordbox's own analysis (bass/mid/high balance from the colour or 3-band waveform, loudness, dynamics, breakdowns, intro/outro length, grid steadiness, phrase mood), " +
        'lightly blended with genre/energy/label. Use mixableOnly to keep only key- and tempo-compatible tracks. Tracks Rekordbox has not analysed are skipped.',
      inputSchema: z.object({
        track: trackRef,
        limit: z.number().int().min(1).max(50).optional(),
        mixableOnly: z.boolean().optional(),
        maxTempoShiftPct: z.number().min(0).max(30).optional(),
        tagWeight: z.number().min(0).max(1).optional().describe('0 = sound only, 1 = tags only (default 0.25)'),
        playlist: z.string().optional().describe('Only search this playlist (id or name)'),
      }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async ({ track, limit, mixableOnly, maxTempoShiftPct, tagWeight, playlist }) =>
      withLibrary(async (lib) => {
        const seed = resolve(lib, track);
        if (!seed) return fail(`No track matches "${track}".`);
        let poolIds: string[] | undefined;
        if (playlist) {
          const p = lib.findPlaylist(playlist);
          if (!p) return fail(`No playlist matches "${playlist}".`);
          poolIds = lib.playlistTracks(p.id).map((t) => t.id);
        }
        const r = await similarTracks(lib, seed.id, { limit, mixableOnly, maxTempoShiftPct, tagWeight, poolIds });
        const seedF = await trackFeatures(lib, seed.id);
        const model = {
          seed: brief(r.seed),
          seedSound: seedF
            ? { bass: seedF.low !== null ? Math.round(seedF.low * 100) + '%' : undefined, highs: seedF.high !== null ? Math.round(seedF.high * 100) + '%' : undefined, dynamics: Math.round(seedF.dynamics * 100) / 100, mood: seedF.mood ?? undefined }
            : undefined,
          analysedCandidates: r.analysed,
          note: r.note,
          similar: r.results.map((s) => ({ ...brief(s.track), similarity: s.similarity, mixable: s.mixable, how: s.why })),
        };
        return ok(model, { view: 'tracks', title: `Sounds like ${label(r.seed)}`, total: r.results.length, tracks: r.results.map((s) => s.track) });
      }),
  );

  // -------------------------------------------------------------- check_analysis
  server.registerTool(
    'check_analysis',
    {
      title: 'Find misanalysed tracks',
      description:
        'Key and BPM sanity checks: flags tracks Rekordbox probably got wrong (half/double-time BPM for the genre, fractional tempos on electronic tracks, ' +
        'keys or BPMs that disagree with what Mixed In Key or the file name says, missing keys, unanalysed tracks; with deep=true also drifting beat grids and grids that disagree with the stored BPM). ' +
        'Read-only. Each issue has a plain fix to do in Rekordbox. To collect them, offer to create a "Check analysis" playlist via edit_library with the returned trackIds.',
      inputSchema: z.object({
        playlist: z.string().optional().describe('Only check this playlist (id or name); default the whole library'),
        trackIds: z.array(z.string()).optional(),
        deep: z.boolean().optional().describe('Also read beat grids (slower)'),
        kinds: z.array(z.enum(CHECK_KINDS)).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      }),
      annotations: readOnly,
    },
    async ({ playlist, trackIds, deep, kinds, limit }) =>
      withLibrary(async (lib) => {
        let tracks = undefined as ReturnType<RekordboxLibrary['playlistTracks']> | undefined;
        if (playlist) {
          const p = lib.findPlaylist(playlist);
          if (!p) return fail(`No playlist matches "${playlist}".`);
          tracks = lib.playlistTracks(p.id);
        } else if (trackIds?.length) tracks = trackIds.map((id) => lib.track(id)).filter((t): t is NonNullable<typeof t> => !!t);
        const r = await checkAnalysis(lib, tracks, { deep, kinds: kinds as CheckKind[] | undefined });
        const lim = limit ?? 60;
        return ok({
          checked: r.checked,
          gridsRead: deep ? r.deepChecked : undefined,
          found: r.issues.length,
          counts: r.counts,
          issues: r.issues.slice(0, lim).map((i) => ({ severity: i.severity, kind: i.kind, track: label(i.track), id: i.track.id, bpm: i.track.bpm, key: i.track.camelot ?? undefined, problem: i.problem, suggestion: i.suggestion, fix: i.fix })),
          trackIds: [...new Set(r.issues.map((i) => i.track.id))].slice(0, 1000),
          ...(r.issues.length > lim ? { note: `Showing ${lim} of ${r.issues.length}, worst first.` } : {}),
          ...(!deep ? { tip: 'Run again with deep=true to also check beat grids.' } : {}),
        });
      }),
  );

  // ------------------------------------------------------------- stems_and_loops
  server.registerTool(
    'stems_and_loops',
    {
      title: 'Stems and loops',
      description:
        'Stems and loop awareness. For a track: its saved loops (length in beats), its stem versions in the library (acapella, instrumental, dub, drum tool, NI .stem files), ' +
        'and stem-friendly sections from the 3-band/colour waveform (where the bass is out, where it is mostly drums) for Rekordbox 7 STEMS or acapellas. ' +
        'Without a track: every song with stem versions in the library, plus mashup ideas (acapellas that fit over other tracks by key and tempo).',
      inputSchema: z.object({ track: trackRef.optional(), mashups: z.number().int().min(0).max(50).optional().describe('How many mashup ideas (default 10)') }),
      annotations: readOnly,
    },
    async ({ track, mashups }) =>
      withLibrary(async (lib) => {
        const all = lib.allTracks();
        if (!track) {
          const groups = stemVersions(all);
          const pairs = mashupPairs(all, { limit: mashups ?? 10 });
          return ok({
            songsWithStemVersions: groups.length,
            stemVersions: groups.slice(0, 40).map((g) => ({ song: g.song, originalId: g.original?.id, versions: g.versions.map((v) => ({ kind: v.kind, id: v.track.id, bpm: v.track.bpm, key: v.track.camelot ?? undefined })) })),
            mashups: pairs.map((p) => ({ vocal: label(p.vocal), vocalId: p.vocal.id, over: label(p.bed), overId: p.bed.id, keyMove: p.keyMove, tempoShiftPct: p.tempoShiftPct })),
            note: 'Rekordbox 7 can split any track into vocal, inst, bass and drums live (STEMS); ask about a specific track for where those parts sit.',
          });
        }
        const t = resolve(lib, track);
        if (!t) return fail(`No track matches "${track}".`);
        const loops = trackLoops(lib, t.id);
        const bands = await trackBands(lib, t.id);
        const sections = bands ? stemSections(bands, t.durationSec) : [];
        const family = stemVersions(all).find((g) => g.original?.id === t.id || g.versions.some((v) => v.track.id === t.id));
        const pairs = stemKind(t) === 'acapella' ? mashupPairs(all, { vocalIds: [t.id], limit: mashups ?? 8 }) : mashupPairs(all, { limit: 200 }).filter((p) => p.bed.id === t.id).slice(0, mashups ?? 8);
        return ok({
          track: brief(toPublic(t)),
          kind: stemKind(t) ?? 'full track',
          loops: loops.map((l) => ({ slot: l.slot ?? 'memory', at: mmss(l.startMs), length: l.beats ? `${l.beats} beats` : mmss(l.lengthMs), comment: l.comment || undefined })),
          stemVersions: family ? family.versions.filter((v) => v.track.id !== t.id).map((v) => ({ kind: v.kind, id: v.track.id, title: v.track.title })) : [],
          ...(family?.original && family.original.id !== t.id ? { original: { id: family.original.id, title: family.original.title } } : {}),
          sections: sections.filter((s) => s.kind !== 'full').map((s) => ({ kind: s.kind, from: mmss(s.startMs), to: mmss(s.endMs), tip: s.hint })),
          bandSource: bands?.source ?? 'none (track not analysed, or analysis files not found)',
          mashups: pairs.map((p) => ({ vocal: label(p.vocal), over: label(p.bed), id: stemKind(t) === 'acapella' ? p.bed.id : p.vocal.id, keyMove: p.keyMove, tempoShiftPct: p.tempoShiftPct })),
        });
      }),
  );

  // ----------------------------------------------------------------- now_playing
  registerAppTool(
    server,
    'now_playing',
    {
      title: 'Now playing (live)',
      description:
        "What is playing right now in Rekordbox (estimated from its live play history, which updates ~30 s into each track), how long is left, tonight's earlier tracks, " +
        'the next tracks of the active saved set, and ranked next-track suggestions that skip what was already played tonight. Use during a set; call again for fresh timing. ' +
        "Reply with the 'say' line when the DJ is mid-mix and wants it short.",
      inputSchema: z.object({
        suggestions: z.number().int().min(0).max(20).optional(),
        historyLagSec: z.number().int().min(0).max(600).optional().describe("Rekordbox's Preferences → Controller/Browse 'Playback time' (default 30)"),
      }),
      annotations: live,
      _meta: uiMeta,
    },
    async ({ suggestions, historyLagSec }) =>
      withLibrary(async (lib) => {
        const np = await nowPlaying(lib, { suggestions, historyLagSec, store: ctx.store });
        const model = {
          say: np.say,
          phase: np.phase,
          track: np.track ? brief(np.track) : null,
          session: np.session ? { name: np.session.name, date: np.session.date } : null,
          elapsed: np.elapsedSec !== null ? mmss(np.elapsedSec * 1000) : undefined,
          remaining: np.remainingSec !== null ? (np.remainingSec >= 0 ? mmss(np.remainingSec * 1000) : `-${mmss(-np.remainingSec * 1000)}`) : undefined,
          earlierTonight: np.earlier.map((t) => label(t)),
          nextFromSet: np.fromSet ? { set: np.fromSet.name, next: np.fromSet.next.map((t) => ({ id: t.id, track: label(t), bpm: t.bpm, key: t.camelot })) } : undefined,
          suggestions: np.suggestions.map((s) => ({ ...brief(s.track), why: s.why })),
          note: 'Timing is an estimate from when Rekordbox logged the track (it logs after the "Playback time" preference, 30 s by default).',
        };
        return np.track
          ? ok(model, { view: 'track', track: np.track, cues: lib.cues(np.track.id), playlists: [], suggestions: np.suggestions.map((s) => ({ track: s.track, reason: s.why })) })
          : ok(model);
      }),
  );

  // ------------------------------------------------------------------ resources
  const json = (uri: string, data: unknown) => ({ contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }] });
  const lib = async () => {
    const l = await getLibrary();
    await l.refresh().catch(() => false);
    return l;
  };

  server.registerResource('Now playing', 'rekordbox://now-playing', { title: 'Now playing', description: 'What is on right now (estimate), time left and next-track suggestions', mimeType: 'application/json' }, async (uri) => {
    const np = await nowPlaying(await lib(), { store: ctx.store, suggestions: 5 });
    return json(uri.href, { say: np.say, phase: np.phase, track: np.track && brief(np.track), remainingSec: np.remainingSec, suggestions: np.suggestions.map((s) => ({ ...brief(s.track), why: s.why })) });
  });

  server.registerResource('Library overview', 'rekordbox://library/overview', { title: 'Library overview', description: 'Track count, genres, BPM range and recent gigs', mimeType: 'application/json' }, async (uri) => {
    const l = await lib();
    return json(uri.href, { ...l.stats(), recentSessions: l.histories().slice(0, 5) });
  });

  server.registerResource('Playlists', 'rekordbox://playlists', { title: 'Playlist tree', description: 'All playlists and folders, nested', mimeType: 'application/json' }, async (uri) => {
    const strip = (n: PlaylistNode): unknown => ({ id: n.id, name: n.name, kind: n.kind, tracks: n.kind === 'folder' ? undefined : n.trackCount, children: n.children?.map(strip) });
    return json(uri.href, (await lib()).playlists().map(strip));
  });

  server.registerResource('Saved sets', 'rekordbox://sets', { title: 'Saved sets', description: 'Sets built with Claude (shared with the Stream Deck)', mimeType: 'application/json' }, async (uri) => {
    const [sets, active] = await Promise.all([ctx.store.listSets(), ctx.store.getActive().catch(() => null)]);
    return json(uri.href, { active: active ? { id: active.setId, name: active.set.name, position: active.position } : null, sets });
  });

  server.registerResource('Last gig', 'rekordbox://history/last', { title: 'Last gig', description: 'The tracks of the most recent play history session', mimeType: 'application/json' }, async (uri) => {
    const l = await lib();
    const s = l.histories().find((h) => h.trackCount > 0);
    return json(uri.href, s ? { session: s, tracks: l.historyTracks(s.id).map((t) => brief(toPublic(t))) } : { session: null, tracks: [] });
  });

  server.registerResource(
    'Track',
    new ResourceTemplate('rekordbox://track/{id}', { list: undefined }),
    { title: 'Track', description: 'One track with its cues, loops and playlists', mimeType: 'application/json' },
    async (uri, vars) => {
      const l = await lib();
      const id = String(Array.isArray(vars.id) ? vars.id[0] : vars.id);
      const t = l.track(id);
      if (!t) return json(uri.href, { error: `No track ${id}` });
      return json(uri.href, { ...toPublic(t), cues: l.cues(t.id), loops: trackLoops(l, t.id), playlists: l.playlistsContaining(t.id).map((p) => p.name) });
    },
  );

  // -------------------------------------------------------------------- prompts
  const prompt = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] });

  server.registerPrompt(
    'prep-gig',
    {
      title: 'Prep my gig',
      description: 'One guided flow: set plan, analysis checks, stems ideas, cue points and export, ready to play',
      argsSchema: z.object({
        when: z.string().optional().describe('e.g. "Friday", "Saturday 11pm"'),
        slot: z.string().optional().describe('warm-up, peak time, closing, full night'),
        minutes: z.string().optional(),
        venue: z.string().optional().describe('club, bar, wedding, festival, rooftop…'),
      }),
    },
    ({ when, slot, minutes, venue }) =>
      prompt(
        `Prep my ${when ? `${when} ` : ''}gig${slot ? ` (${slot})` : ''}${minutes ? `, ${minutes} minutes` : ''}${venue ? ` at a ${venue}` : ''}. Work through these steps, keep each update short, and wait for my OK where noted:\n` +
          '1. Call library_overview and gig_insights to see my library and how I usually play.\n' +
          '2. Use find_tracks to pull a pool that fits (e.g. the right BPM range and energy, things I rated well, a few never played out). Then build_set with the right venue profile and avoid my last 2 gigs.\n' +
          '3. Run check_analysis with deep=true on the set\'s tracks and tell me which ones need a fix in Rekordbox before the gig.\n' +
          '4. Run plan_transitions on the set and point out the 3 trickiest mixes. For any acapella or stem-friendly moments, use stems_and_loops.\n' +
          '5. Show me the final list. After I say OK: save it with build_set save=true and offer to write it to Rekordbox as a playlist inside a "Gigs" folder via edit_library (preview first).\n' +
          '6. Finish with gig_prep for the checklist (USB, missing files, cue points).',
      ),
  );

  server.registerPrompt(
    'live-copilot',
    { title: 'Live co-pilot', description: 'Mid-set help: what is on, how long is left, what to play next', argsSchema: z.object({ energy: z.string().optional().describe('up, down or same') }) },
    ({ energy }) =>
      prompt(
        `I'm playing live. Call now_playing and answer in at most two short lines: what's on and time left, then your #1 next track${energy ? ` (energy ${energy})` : ''} with a 3-word reason. ` +
          'If a track from my active set is next, prefer it. When I ask again, call now_playing again; never repeat a track already played tonight.',
      ),
  );

  server.registerPrompt(
    'fix-analysis',
    { title: 'Fix misanalysed tracks', description: 'Find tracks with wrong BPMs, keys or drifting grids and plan the fixes', argsSchema: z.object({ playlist: z.string().optional() }) },
    ({ playlist }) =>
      prompt(
        `Run check_analysis${playlist ? ` on playlist "${playlist}"` : ''} with deep=true. Group the problems by what to do in Rekordbox (re-analyse, halve/double the BPM, fix the key), worst first, ` +
          'and offer to put the affected tracks in a "Check analysis" playlist with edit_library (preview first) so I can fix them in one sitting.',
      ),
  );

  server.registerPrompt(
    'sounds-like',
    { title: 'More like this', description: 'Tracks that sound like one you love', argsSchema: z.object({ track: z.string().describe('Artist - Title, or "now"') }) },
    ({ track }) =>
      prompt(
        `Call similar_tracks for "${track}" (and again with mixableOnly=true). Give me the 8 closest, say in a few words how each one sounds compared with mine, and mark the ones I could mix straight in. Offer to make a playlist of them.`,
      ),
  );

  server.registerPrompt(
    'mashup-ideas',
    { title: 'Mashup ideas', description: 'Acapellas and stems that fit over other tracks', argsSchema: z.object({ track: z.string().optional() }) },
    ({ track }) =>
      prompt(
        `Call stems_and_loops${track ? ` for "${track}"` : ''}. Suggest 5 mashups or stem tricks I could actually play: which vocal over which track, the key move and pitch change, and where in the bed track to bring it in (use the stem-friendly sections). Keep it practical.`,
      ),
  );

  server.registerPrompt(
    'ask-library',
    { title: 'Ask my library', description: 'Plain-English search, e.g. "dark techno 124-128, never played out"', argsSchema: z.object({ question: z.string() }) },
    ({ question }) =>
      prompt(`Call find_tracks with query "${question}". Tell me in one line how you read it (and anything you ignored), then list the best matches. Offer to build a set or playlist from them.`),
  );
}

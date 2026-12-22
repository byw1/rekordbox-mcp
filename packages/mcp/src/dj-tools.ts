/**
 * The "smart DJ" tools: energy-curve set building, next-track suggestions,
 * phrase-aware transition plans, gig insights, smart crates, library cleanup,
 * plus MCP prompts for common workflows.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import {
  cleanupSuggestions,
  describeSet,
  audioSnippet,
  digCrate,
  DjBrain,
  explainMix,
  exportM3u8,
  findPath,
  findVenue,
  findDuplicates,
  gigInsights,
  gigRecap,
  recapCardSvg,
  suggestTags,
  gigTemplate,
  planSet,
  planTransition,
  matchedBpm,
  scoreTransition,
  SHAPES,
  shrinkWaveform,
  smartCrates,
  SnippetUnavailableError,
  toLocalPath,
  summariseGig,
  isDemoLibrary,
  toPublic,
  toSetTrack,
  VENUES,
  type PublicTrack,
  type RekordboxLibrary,
  type SetPlan,
  type SetShape,
  type SharedStore,
  type Track,
  type TrackInsight,
} from '@rekordbox-companion/core';

import type { PluginHost } from '@rekordbox-companion/plugin-api/host';
import { pluginCrates, pluginCurve, pluginShapes } from './plugin-tools.js';

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export interface DjToolContext {
  withLibrary: (fn: (lib: RekordboxLibrary) => Promise<ToolResult> | ToolResult) => Promise<ToolResult>;
  ok: (model: unknown, ui?: Record<string, unknown>) => ToolResult;
  fail: (message: string) => ToolResult;
  brief: (t: PublicTrack) => Record<string, unknown>;
  resolveTrack: (lib: RekordboxLibrary, ref: string) => Track | undefined;
  uiMeta: Record<string, unknown>;
  store: SharedStore;
  exportDir?: string;
  /** Community plugins: their crates and set shapes join the built-in ones */
  plugins?: PluginHost;
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const shapeEnum = z.enum(Object.keys(SHAPES) as [SetShape, ...SetShape[]]);
const trackRef = z.string().describe('Track id, or text like "Artist - Title" to look it up');

function mmss(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function hms(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

function label(t: { artist: string; title: string }): string {
  return t.artist ? `${t.artist} – ${t.title}` : t.title;
}

async function insight(lib: RekordboxLibrary, id: string): Promise<TrackInsight> {
  const a = await lib.analysis(id).catch(() => null);
  return { phrases: a?.phrases ?? null, beats: a?.beats.slice(0, 4) ?? null, cues: lib.cues(id) };
}

function setModel(ctx: DjToolContext, name: string, plan: SetPlan, extra: Record<string, unknown> = {}) {
  const pub = plan.steps.map((s) => toPublic(s.track));
  const transitions = plan.steps.slice(1).map((s, i) => {
    const prev = plan.steps[i]!.track;
    const tr = s.transition;
    return `${prev.camelot ?? '?'} → ${s.track.camelot ?? '?'} · ${prev.bpm} → ${s.track.bpm} BPM${tr ? ` · ${tr.keyMove ?? 'key ?'}${tr.energyDelta ? `, energy ${tr.energyDelta > 0 ? '+' : ''}${tr.energyDelta}` : ''}${tr.playedBefore ? `, played ${tr.playedBefore}× before` : ''}` : ''}`;
  });
  const model = {
    name,
    fit: plan.fit,
    playTime: hms(plan.playMinutes * 60),
    warnings: plan.warnings.length ? plan.warnings : undefined,
    tracks: plan.steps.map((s, i) => ({ ...ctx.brief(pub[i]!), energy: s.energy, target: s.targetEnergy, mix: s.transition?.reasons.join(', ') })),
    ...extra,
  };
  const ui = {
    view: 'set',
    name,
    tracks: pub,
    transitions,
    fit: plan.fit,
    playTime: hms(plan.playMinutes * 60),
    steps: plan.steps.map((s) => ({ energy: s.energy, target: s.targetEnergy, score: s.transition?.score ?? null, move: s.transition?.keyMove ?? null })),
    warnings: plan.warnings,
    summary: { duration: hms(plan.playMinutes * 60) },
    ...extra,
  };
  return { model, ui };
}

function mergeChanges(groups: ReturnType<typeof findDuplicates>, limit: number) {
  const ops = groups
    .filter((g) => g.kind === 'exact' && g.keepId)
    .slice(0, limit)
    .map((g) => ({ op: 'mergeTracks' as const, keep: g.keepId!, remove: g.tracks.filter((t) => t.id !== g.keepId).map((t) => t.id), song: label(g), why: g.why }));
  return {
    mergeChanges: ops.map(({ op, keep, remove }) => ({ op, keep, remove })),
    mergePlan: ops.map((o) => `${o.song}: keep ${o.keep}, fold in ${o.remove.join(', ')} (${o.why})`),
  };
}

function tagChanges(brain: DjBrain, limit: number) {
  const s = suggestTags(brain, { limit: limit * 8 });
  const tagOps = new Map<string, string[]>();
  for (const x of s.filter((x) => x.kind === 'myTag')) (tagOps.get(x.value) ?? tagOps.set(x.value, []).get(x.value)!).push(x.track.id);
  return {
    tagSuggestions: s.slice(0, limit * 2).map((x) => ({ id: x.track.id, track: label(x.track), [x.kind === 'myTag' ? 'myTag' : 'genre']: x.value, confidence: x.confidence, why: x.why })),
    tagChanges: [...tagOps.entries()].map(([tag, trackIds]) => ({ op: 'addMyTag' as const, tag, trackIds })),
    genreNote: s.some((x) => x.kind === 'genre') ? 'Genre suggestions are for you to set in Rekordbox (genre editing is not supported here yet).' : undefined,
  };
}

export function registerDjTools(server: McpServer, ctx: DjToolContext): void {
  const { withLibrary, ok, fail, brief, resolveTrack, uiMeta } = ctx;
  const extraShapes = pluginShapes(ctx.plugins);

  // ------------------------------------------------------------------ build_set
  registerAppTool(
    server,
    'build_set',
    {
      title: 'Build a DJ set',
      description:
        'Plans an ordered DJ set that follows an energy curve (warm-up, peak, full-night journey, closing...) with harmonic, in-tempo transitions, preferring mixes the DJ has played before. ' +
        'Give a length in minutes or tracks, and optionally a seed track, a playlist or genre to draw from, a BPM range, or a past gig to copy the shape of ("like"). ' +
        'Give a venue (club, bar, wedding, festival, warmup, afterhours, corporate, rooftop, radio) for sensible defaults. ' +
        'Pass trackIds to score/re-order a set you curated yourself. save=true saves it for the Stream Deck and as a playlist file for Rekordbox (File → Import → Import Playlist). ' +
        'Follow up with plan_transitions for exact mix points.',
      inputSchema: z.object({
        name: z.string().optional().describe('Name for the set'),
        venue: z.string().optional().describe(`Where you are playing; sets shape, energy, BPM range and how familiar the tracks should be. One of: ${Object.values(VENUES).map((v) => `${v.id} (${v.description})`).join('; ')}. Explicit shape/energy/BPM arguments override it.`),
        durationMin: z.number().min(5).max(600).optional().describe('Target set length in minutes'),
        length: z.number().min(2).max(80).optional().describe('Number of tracks (default 12 if no durationMin)'),
        shape: (extraShapes.length ? z.enum([...Object.keys(SHAPES), ...extraShapes.map((s) => s.id)]) : shapeEnum).optional().describe([...Object.entries(SHAPES), ...extraShapes.map((s) => [s.id, s.description] as const)].map(([k, v]) => `${k}: ${v}`).join('; ')),
        energyStart: z.number().min(1).max(10).optional(),
        energyEnd: z.number().min(1).max(10).optional(),
        seed: z.string().optional().describe('First track (id or "Artist - Title")'),
        playlist: z.string().optional().describe('Only use tracks from this playlist'),
        genre: z.string().optional().describe('Only use tracks whose genre contains this text'),
        bpmStart: z.number().optional(),
        bpmEnd: z.number().optional(),
        like: z.string().optional().describe('Copy the energy and BPM shape of a past gig: session id, date (YYYY-MM-DD) or "last". Its tracks are left out.'),
        avoidRecentGigs: z.number().min(0).max(20).optional().describe('Leave out tracks played in the last N gigs'),
        minRating: z.number().min(0).max(5).optional(),
        maxTempoShiftPct: z.number().min(0).max(16).optional(),
        trackIds: z.array(z.string()).optional().describe('Use exactly these tracks in this order'),
        save: z.boolean().optional().describe('Save for Stream Deck and export an importable playlist file'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: uiMeta,
    },
    async (args) =>
      withLibrary(async (lib) => {
        const brain = DjBrain.for(lib);
        let plan: SetPlan;
        const extra: Record<string, unknown> = {};
        const customShape = extraShapes.find((s) => s.id === args.shape);
        const shape = customShape ? undefined : (args.shape as SetShape | undefined);
        if (args.trackIds?.length) {
          const tracks = args.trackIds.map((id) => lib.track(id)).filter((t): t is Track => !!t);
          if (!tracks.length) return fail('None of those track ids exist.');
          plan = describeSet(brain, tracks, { shape });
        } else {
          let pool: readonly Track[] = lib.allTracks();
          if (args.playlist) {
            const p = lib.findPlaylist(args.playlist);
            if (!p) return fail(`No playlist matches "${args.playlist}".`);
            pool = lib.playlistTracks(p.id);
          }
          if (args.genre) {
            const g = args.genre.toLowerCase();
            pool = pool.filter((t) => t.genre.toLowerCase().includes(g));
          }
          const venue = args.venue ? findVenue(args.venue) : null;
          if (args.venue && !venue) return fail(`Unknown venue "${args.venue}". Try: ${Object.keys(VENUES).join(', ')}.`);
          const minRating = args.minRating ?? venue?.minRating;
          if (minRating) {
            const rated = pool.filter((t) => t.rating >= minRating);
            if (rated.length >= 20 || args.minRating) pool = rated;
          }
          if (venue && !args.bpmStart && !args.bpmEnd && !args.like) {
            const [lo, hi] = venue.bpm;
            const mid = (lo + hi) / 2;
            const inRange = pool.filter((t) => {
              const b = matchedBpm(mid, t.bpm);
              return b >= lo * 0.97 && b <= hi * 1.03;
            });
            if (inRange.length >= 20) pool = inRange;
          }
          if (venue) extra.venue = { name: venue.name, tips: venue.tips };
          const exclude = args.avoidRecentGigs ? brain.recentlyPlayed(args.avoidRecentGigs) : new Set<string>();
          let energyCurve: number[] | undefined = customShape && pluginCurve(customShape);
          let bpmCurve: number[] | undefined;
          let length = args.length;
          if (args.like) {
            const s = brain.findSession(args.like);
            if (!s) return fail(`No past gig matches "${args.like}". Use play_history to list them.`);
            const tpl = gigTemplate(brain, s);
            energyCurve = tpl.energyCurve;
            bpmCurve = args.bpmStart || args.bpmEnd ? undefined : tpl.bpmCurve;
            length ??= tpl.length;
            s.tracks.forEach((t) => exclude.add(t.id));
            extra.basedOn = { session: s.session.name, date: s.session.date };
          }
          let seed: Track | undefined;
          if (args.seed) {
            seed = resolveTrack(lib, args.seed);
            if (!seed) return fail(`No track matches "${args.seed}".`);
            exclude.delete(seed.id);
          }
          if (!pool.length) return fail('No tracks match those filters.');
          plan = planSet(brain, {
            pool,
            seed,
            length,
            durationMin: args.durationMin,
            shape: shape ?? venue?.shape,
            energyStart: args.energyStart ?? (args.shape ? undefined : venue?.energyStart),
            energyEnd: args.energyEnd ?? (args.shape ? undefined : venue?.energyEnd),
            familiarity: venue?.familiarity,
            energyCurve,
            bpmCurve,
            bpmStart: args.bpmStart,
            bpmEnd: args.bpmEnd,
            maxTempoShiftPct: args.maxTempoShiftPct,
            excludeIds: exclude,
          });
          extra.shape = args.like ? 'like past gig' : args.shape ?? venue?.shape ?? 'journey';
        }
        if (!plan.steps.length) return fail(plan.warnings.join(' ') || 'Could not build a set from those tracks.');
        const name = args.name ?? `Set ${new Date().toISOString().slice(0, 10)}`;
        if (args.save) {
          const set = await ctx.store.saveSet(name, plan.steps.map((s) => toSetTrack(toPublic(s.track))));
          await ctx.store.setActive(set.id, 0);
          const file = await exportM3u8(set, ctx.exportDir);
          extra.saved = { id: set.id, playlistFile: file };
          extra.note = 'Saved. It is now the active set on the Stream Deck. To get it into Rekordbox: File → Import → Import Playlist and pick the playlistFile.';
        } else {
          extra.saved = null;
          extra.note = 'Not saved yet. Call again with trackIds and save=true to keep it. The user can also drag to reorder in the panel.';
        }
        const { model, ui } = setModel(ctx, name, plan, extra);
        return ok(model, ui);
      }),
  );

  // --------------------------------------------------------- suggest_next_tracks
  registerAppTool(
    server,
    'suggest_next_tracks',
    {
      title: 'What to play next',
      description:
        'Ranks tracks that mix well after a given track: harmonic key move, tempo (half/double aware), energy direction, and transitions the DJ has played before. ' +
        'Use "last" as the track to start from the most recently played track in Rekordbox history. ' +
        'Requests and bridges: give "toward" (a track someone asked for, or where you want to end up) to get the smoothest routes from the current track to it, ' +
        'e.g. "how do I get to X in 3 tracks?" (steps=3; default tries 1–4 tracks in between).',
      inputSchema: z.object({
        track: trackRef,
        toward: trackRef.optional().describe('Destination track: returns routes from track to it instead of single suggestions'),
        steps: z.number().int().min(0).max(8).optional().describe('With toward: exact number of tracks in between (0 = straight mix)'),
        limit: z.number().min(1).max(50).optional(),
        energy: z.enum(['up', 'down', 'same']).optional().describe('Where to take the floor next'),
        maxTempoShiftPct: z.number().min(0).max(16).optional().describe('Max pitch change in %, default 6'),
        playlist: z.string().optional().describe('Only suggest from this playlist (id or name)'),
        avoidRecentGigs: z.number().min(0).max(20).optional().describe('Leave out tracks played in the last N gigs'),
      }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async ({ track, toward, steps, limit, energy, maxTempoShiftPct, playlist, avoidRecentGigs }) =>
      withLibrary((lib) => {
        const brain = DjBrain.for(lib);
        const t = track === 'last' ? lib.lastPlayed()?.track : resolveTrack(lib, track);
        if (!t) return fail(track === 'last' ? 'No play history yet.' : `No track matches "${track}".`);
        let pool: readonly Track[] = lib.allTracks();
        if (playlist) {
          const p = lib.findPlaylist(playlist);
          if (!p) return fail(`No playlist matches "${playlist}".`);
          pool = lib.playlistTracks(p.id);
        }
        const exclude = avoidRecentGigs ? brain.recentlyPlayed(avoidRecentGigs) : new Set<string>();

        if (toward) {
          const dest = resolveTrack(lib, toward);
          if (!dest) return fail(`No track matches "${toward}".`);
          if (dest.id === t.id) return fail('That is the track you are already playing.');
          const routes = findPath(brain, t, dest, { pool, steps, maxTempoShiftPct, excludeIds: exclude, limit: Math.min(limit ?? 3, 5) });
          if (!routes.length) {
            return fail(`No route from "${label(t)}" to "${label(dest)}"${steps !== undefined ? ` in exactly ${steps} track${steps === 1 ? '' : 's'}` : ''} with clean mixes. Try more steps, a higher maxTempoShiftPct, or drop the playlist filter.`);
          }
          const best = routes[0]!;
          const plan = describeSet(brain, best.tracks);
          const between = best.tracks.length - 2;
          const name = `Route to ${dest.title}`;
          const { ui } = setModel(ctx, name, plan, { saved: null });
          return ok(
            {
              from: label(t),
              to: label(dest),
              routes: routes.map((r, i) => ({
                route: i + 1,
                tracksInBetween: r.tracks.length - 2,
                smoothness: r.smoothness,
                tracks: r.tracks.map((x) => ({ ...brief(toPublic(x)), energy: brain.energy(x).level })),
                mixes: r.transitions.map((x, j) => `${label(r.tracks[j]!)} → ${label(r.tracks[j + 1]!)}: ${x.reasons.join(', ')}`),
                warnings: r.warnings.length ? r.warnings : undefined,
              })),
              note: 'Route 1 is the smoothest. Follow up with plan_transitions (trackIds) for exact mix points.',
            },
            { ...ui, readOnly: true, subtitle: `${between === 0 ? 'Mix straight in' : `${between} track${between === 1 ? '' : 's'} in between`} · ${best.smoothness}% smooth${routes.length > 1 ? ` · ${routes.length - 1} other route${routes.length > 2 ? 's' : ''} in the chat` : ''}` },
          );
        }

        const want = energy === 'up' ? 1 : energy === 'down' ? -1 : 0;
        const scored = pool
          .filter((c) => c.id !== t.id && !c.isSample && !exclude.has(c.id))
          .map((c) => ({ c, s: scoreTransition(brain, t, c, { maxTempoShiftPct, wantEnergyDelta: want }) }))
          .filter((x): x is { c: Track; s: NonNullable<typeof x.s> } => !!x.s)
          .filter((x) => (energy === 'up' ? x.s.energyDelta >= 0 : energy === 'down' ? x.s.energyDelta <= 0 : true))
          .sort((a, b) => b.s.score - a.s.score)
          .slice(0, limit ?? 10);
        const from = toPublic(t);
        return ok(
          { from: { ...brief(from), energy: brain.energy(t).level }, suggestions: scored.map((x) => ({ ...brief(toPublic(x.c)), energy: brain.energy(x.c).level, score: x.s.score, why: x.s.reasons.join(', ') })) },
          {
            view: 'tracks',
            title: `After ${label(t)}`,
            total: scored.length,
            tracks: scored.map((x) => toPublic(x.c)),
            reasons: Object.fromEntries(scored.map((x) => [x.c.id, x.s.reasons.join(' · ')])),
          },
        );
      }),
  );

  // ------------------------------------------------------------- plan_transitions
  registerAppTool(
    server,
    'plan_transitions',
    {
      title: 'Plan the mixes',
      description:
        'Phrase-aware mix plan for each transition: when to start mixing out (outro phrase, memory cue), where to cue the next track, how many bars to blend, ' +
        'pitch change, and a technique for the key move and energy change. Give a saved set id, a list of trackIds in order, or just from/to. ' +
        'explain=true adds a plain-language lesson for each mix (why the keys work, what the pitch change does, energy and phrasing): use it when the DJ wants to learn or asks "why".',
      inputSchema: z.object({
        setId: z.string().optional().describe('A saved set id (see saved_sets)'),
        trackIds: z.array(z.string()).optional().describe('Tracks in play order'),
        from: trackRef.optional(),
        to: trackRef.optional(),
        explain: z.boolean().optional().describe('Teach me: explain why each mix works'),
      }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async ({ setId, trackIds, from, to, explain }) =>
      withLibrary(async (lib) => {
        const brain = DjBrain.for(lib);
        let tracks: Track[] = [];
        let name = 'Transitions';
        if (setId) {
          const set = await ctx.store.getSet(setId);
          if (!set) return fail(`No saved set with id "${setId}".`);
          tracks = set.tracks.map((t) => lib.track(t.id)).filter((t): t is Track => !!t);
          name = set.name;
        } else if (trackIds?.length) {
          tracks = trackIds.map((id) => lib.track(id)).filter((t): t is Track => !!t);
        } else if (from && to) {
          const a = resolveTrack(lib, from);
          const b = resolveTrack(lib, to);
          if (!a || !b) return fail(`No track matches "${!a ? from : to}".`);
          tracks = [a, b];
        }
        if (tracks.length < 2) return fail('Give at least two tracks (setId, trackIds, or from + to).');
        tracks = tracks.slice(0, 41);
        const insights = await Promise.all(tracks.map((t) => insight(lib, t.id)));
        const plans = tracks.slice(1).map((b, i) => {
          const a = tracks[i]!;
          const p = planTransition(brain, a, b, insights[i], insights[i + 1]);
          return {
            from: label(a),
            to: label(b),
            fromId: a.id,
            toId: b.id,
            keys: `${a.camelot ?? '?'} → ${b.camelot ?? '?'} (${p.keyMove ?? 'unknown'})`,
            bpm: `${a.bpm} → ${b.bpm}${p.halfDouble ? ' (half/double time)' : ''}`,
            pitch: p.pitchPct ? `${p.pitchPct > 0 ? '+' : ''}${p.pitchPct}%` : '0%',
            startMixAt: `${mmss(p.mixOutAtMs)} (${p.mixOutFrom})`,
            cueNextAt: `${mmss(p.mixInAtMs)} (${p.mixInFrom})`,
            blendBars: p.blendBars,
            technique: p.technique,
            tips: p.tips,
            difficulty: p.difficulty,
            whyItWorks: explain ? explainMix(brain, a, b).map((l) => l.text) : undefined,
          };
        });
        const hard = plans.filter((p) => p.difficulty === 'hard').length;
        return ok(
          { set: name, transitions: plans, summary: `${plans.length} transitions: ${plans.length - hard} straightforward, ${hard} tricky.` },
          { view: 'transitions', title: name, transitions: plans, tracks: tracks.map(toPublic), teach: !!explain },
        );
      }),
  );

  // ----------------------------------------------------------------- gig_insights
  registerAppTool(
    server,
    'gig_insights',
    {
      title: 'Insights from past gigs',
      description:
        "What the DJ's play history says: shape and smoothness of recent sets, signature transitions they repeat, go-to tracks, favourites they haven't played lately, and highly rated tracks they've never played out. " +
        'Pass a session (id, date or "last") for a post-gig recap: stats, peak moment, debuts and comebacks, smoothest and roughest mix, highlights. card=true also writes a shareable 1080×1350 recap image (SVG).',
      inputSchema: z.object({
        session: z.string().optional().describe('Review one gig: id, date (YYYY-MM-DD) or "last"'),
        sessions: z.number().min(1).max(50).optional().describe('How many recent gigs to analyse, default 10'),
        limit: z.number().min(1).max(50).optional(),
        card: z.boolean().optional().describe('With session: write a shareable recap card image'),
        title: z.string().optional().describe('Title for the recap card, e.g. the venue'),
        djName: z.string().optional().describe('DJ name for the recap card'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta,
    },
    async ({ session, sessions, limit, card, title, djName }) =>
      withLibrary(async (lib) => {
        const brain = DjBrain.for(lib);
        if (!brain.sessions.length) return ok({ note: 'No play history in Rekordbox yet. Gig insights need at least one recorded session.' });
        if (session) {
          const s = brain.findSession(session);
          if (!s) return fail(`No gig matches "${session}".`);
          const sum = summariseGig(brain, s);
          const plan = describeSet(brain, s.tracks);
          const weakest = plan.steps
            .slice(1)
            .map((st, i) => ({ from: plan.steps[i]!.track, to: st.track, score: st.transition?.score ?? 0, why: st.transition?.reasons.join(', ') ?? '' }))
            .sort((a, b) => a.score - b.score)
            .slice(0, 3)
            .map((w) => ({ from: label(w.from), to: label(w.to), why: w.why }));
          const recap = gigRecap(brain, s);
          let cardFile: string | undefined;
          let cardSvg: string | undefined;
          if (card) {
            cardSvg = recapCardSvg(recap, { title, djName });
            const dir = ctx.exportDir ?? join(homedir(), 'Music', 'Rekordbox Companion');
            await mkdir(dir, { recursive: true });
            cardFile = join(dir, `Recap ${(recap.date ?? recap.name).replace(/[\\/:*?"<>|]+/g, '-')}.svg`);
            await writeFile(cardFile, cardSvg);
          }
          const { ui } = setModel(ctx, sum.name, plan, { saved: null });
          return ok(
            {
              ...sum,
              highlights: recap.highlights,
              peak: recap.peak ? { track: label(recap.peak.track), energy: recap.peak.energy, position: recap.peak.position } : null,
              debuts: recap.debuts.map(label),
              comebacks: recap.comebacks.map(label),
              smoothestMix: recap.smoothest ? `${label(recap.smoothest.from)} → ${label(recap.smoothest.to)} (${recap.smoothest.why})` : null,
              longestSmoothRun: recap.longestFlow,
              keysUsed: recap.keysUsed,
              tracks: plan.steps.map((st) => ({ ...brief(toPublic(st.track)), energy: st.energy })),
              roughestMixes: weakest,
              cardFile,
              note: cardFile ? 'The recap card is an SVG image: open it in a browser to view, screenshot or share it.' : undefined,
            },
            { ...ui, view: 'set', readOnly: true, subtitle: `${sum.date ?? ''} · ${sum.arc} · ${sum.smoothness}% smooth`, recap: { highlights: recap.highlights, card: cardSvg ?? null, cardFile: cardFile ?? null } },
          );
        }
        const ins = gigInsights(brain, { sessions, limit });
        const tl = (t: Track) => ({ id: t.id, track: label(t), bpm: t.bpm, key: t.camelot });
        return ok(
          {
            totalSessions: ins.totalSessions,
            habits: ins.habits,
            sessions: ins.sessions.map((s) => ({ id: s.id, name: s.name, date: s.date, tracks: s.tracks, minutes: s.minutes, arc: s.arc, smoothness: s.smoothness, bpm: `${s.bpm.min}–${s.bpm.max}`, genres: s.topGenres })),
            signatureTransitions: ins.signatureTransitions.map((p) => ({ from: label(p.from), to: label(p.to), times: p.times })),
            goTo: ins.goTo.map((x) => ({ ...tl(x.track), gigs: x.sessions, last: x.last })),
            restingFavourites: ins.restingFavourites.map((x) => ({ ...tl(x.track), gigs: x.sessions, last: x.last })),
            unplayedGems: ins.unplayedGems.map(tl),
          },
          {
            view: 'gigs',
            habits: ins.habits,
            sessions: ins.sessions,
            signature: ins.signatureTransitions.map((p) => ({ from: toPublic(p.from), to: toPublic(p.to), times: p.times })),
            goTo: ins.goTo.map((x) => ({ track: toPublic(x.track), sessions: x.sessions })),
            resting: ins.restingFavourites.map((x) => ({ track: toPublic(x.track), sessions: x.sessions, last: x.last })),
            gems: ins.unplayedGems.map(toPublic),
          },
        );
      }),
  );

  // ----------------------------------------------------------------- smart_crates
  registerAppTool(
    server,
    'smart_crates',
    {
      title: 'Smart crates',
      description:
        'Auto-generated crates from the library: fresh unplayed tracks, forgotten gems, peak-time weapons, warm-up selectors, and genre × BPM clusters, each in harmonic order. ' +
        'Also "Deep cuts": the crate digger, finding tracks you have not played out for a year (or ever) that sound like your recent gigs and mix into them. ' +
        'Pass like (a track or playlist) to dig for forgotten tracks that fit it instead. ' +
        'Without crate: lists them. With crate: returns its tracks. save=true exports the crate as a playlist file to import into Rekordbox.',
      inputSchema: z.object({
        crate: z.string().optional().describe('Crate id from the list'),
        like: z.string().optional().describe('Dig for forgotten tracks that fit this track or playlist'),
        save: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta,
    },
    async ({ crate, like, save }) =>
      withLibrary(async (lib) => {
        const brain = DjBrain.for(lib);
        const crates = [...smartCrates(brain), ...pluginCrates(ctx.plugins, lib)];
        const why: Record<string, string> = {};
        if (like) {
          const p = lib.findPlaylist(like);
          const t = p ? null : resolveTrack(lib, like);
          if (!p && !t) return fail(`No track or playlist matches "${like}".`);
          const ref = p ? lib.playlistTracks(p.id) : [t!];
          const dug = digCrate(brain, { like: ref, restingDays: 180 });
          dug.tracks.forEach((d) => (why[d.track.id] = d.why.join(' · ')));
          crates.unshift({ id: 'dig', name: `Dug up for ${p ? p.name : label(t!)}`, description: `Forgotten tracks that fit ${p ? `the playlist "${p.name}"` : label(t!)}.`, tracks: dug.tracks.map((d) => d.track) });
          crate ??= 'dig';
        } else {
          const dug = digCrate(brain);
          dug.tracks.forEach((d) => (why[d.track.id] = d.why.join(' · ')));
          if (dug.tracks.length >= 3) crates.splice(Math.min(2, crates.length), 0, { id: 'deep-cuts', name: 'Deep cuts', description: `Not played out for a year or more, but fits ${dug.reference}.`, tracks: dug.tracks.map((d) => d.track) });
        }
        if (!crate) {
          return ok(
            { crates: crates.map((c) => ({ id: c.id, name: c.name, description: c.description, tracks: c.tracks.length, sample: c.tracks.slice(0, 3).map(label) })) },
            { view: 'crates', crates: crates.map((c) => ({ id: c.id, name: c.name, description: c.description, count: c.tracks.length, energy: Math.round((c.tracks.reduce((a, t) => a + brain.energy(t).level, 0) / Math.max(1, c.tracks.length)) * 10) / 10, sample: c.tracks.slice(0, 3).map(toPublic) })) },
          );
        }
        const want = crate.toLowerCase();
        const c = crates.find((x) => x.id === crate || x.name.toLowerCase() === want);
        if (!c) return fail(`No crate "${crate}". Call smart_crates without arguments to list them.`);
        let playlistFile: string | undefined;
        if (save) {
          playlistFile = await exportM3u8({ id: c.id, name: `Crate - ${c.name}`, createdAt: new Date().toISOString(), tracks: c.tracks.map((t) => toSetTrack(toPublic(t))) }, ctx.exportDir);
        }
        const pub = c.tracks.map(toPublic);
        return ok(
          { crate: c.name, description: c.description, playlistFile, note: playlistFile ? 'Import in Rekordbox: File → Import → Import Playlist.' : undefined, tracks: c.tracks.map((t) => ({ ...brief(toPublic(t)), energy: brain.energy(t).level, why: why[t.id] })) },
          { view: 'tracks', title: c.name, subtitle: c.description, total: pub.length, tracks: pub, crateId: c.id, saved: playlistFile ?? null, reasons: Object.fromEntries(c.tracks.filter((t) => why[t.id]).map((t) => [t.id, why[t.id]!])) },
        );
      }),
  );

  // --------------------------------------------------------------- track_preview
  registerAppTool(
    server,
    'track_preview',
    {
      title: 'Track preview',
      description: 'Panel-only: a compact waveform and a short audio clip of a track (from its first cue, its first drop, its outro, or a time in seconds).',
      inputSchema: z.object({
        track: trackRef,
        at: z.union([z.enum(['cue', 'drop', 'outro']), z.number().min(0)]).optional(),
        seconds: z.number().min(2).max(30).optional(),
        audio: z.boolean().optional().describe('Include the audio clip (default true)'),
      }),
      annotations: readOnly,
      _meta: { ui: { ...(uiMeta.ui as Record<string, unknown>), visibility: ['app'] } },
    },
    async ({ track, at, seconds, audio }) =>
      withLibrary(async (lib) => {
        const t = resolveTrack(lib, track);
        if (!t) return fail(`No track matches "${track}".`);
        const a = await lib.analysis(t.id).catch(() => null);
        const cues = lib.cues(t.id);
        const phrases = (a?.phrases ?? []).filter((p) => p.startMs !== null);
        let startMs = 0;
        let from = 'start';
        const want = at ?? 'cue';
        if (typeof want === 'number') {
          startMs = want * 1000;
          from = `${mmss(startMs)}`;
        } else if (want === 'drop') {
          const drop = phrases.find((p) => /chorus|up/i.test(p.label));
          if (drop) {
            startMs = Math.max(0, drop.startMs! - 4000);
            from = `just before the ${drop.label.toLowerCase()}`;
          } else {
            startMs = t.durationSec * 1000 * 0.35;
            from = 'about a third in (no phrase data)';
          }
        } else if (want === 'outro') {
          const outro = [...phrases].reverse().find((p) => /outro/i.test(p.label));
          startMs = outro?.startMs ?? Math.max(0, t.durationSec * 1000 - 45_000);
          from = outro ? 'the outro' : 'near the end';
        } else {
          const c = cues.find((x) => x.kind === 'memory') ?? cues.find((x) => x.kind === 'hot');
          startMs = c?.timeMs ?? a?.beats?.[0]?.timeMs ?? 0;
          from = c ? (c.slot ? `hot cue ${c.slot}` : 'your first memory cue') : 'the first beat';
        }
        let clip: { mime: string; base64: string; startSec: number; seconds: number } | null = null;
        let note: string | undefined;
        if (audio !== false) {
          if (t.source === 'streaming' || !t.path) note = 'Streaming tracks cannot be previewed here.';
          else if (isDemoLibrary(lib.location.dbPath)) note = 'Demo tracks are made up, so there is no sound to play.';
          else {
            try {
              const sn = await audioSnippet(toLocalPath(t.path), { startSec: startMs / 1000, seconds: seconds ?? 15, durationSec: t.durationSec, bitrateKbps: t.bitrate });
              clip = { mime: sn.mime, base64: sn.data.toString('base64'), startSec: Math.round(sn.startSec * 10) / 10, seconds: Math.round(sn.seconds * 10) / 10 };
            } catch (e) {
              if (e instanceof SnippetUnavailableError) note = e.message;
              else throw e;
            }
          }
        }
        return {
          content: [{ type: 'text' as const, text: `${label(t)}: preview from ${from}${clip ? ` (${clip.seconds}s)` : note ? ` (${note})` : ''}.` }],
          structuredContent: {
            view: 'preview',
            trackId: t.id,
            durationSec: t.durationSec,
            waveform: shrinkWaveform(a?.waveform ?? [], 120),
            phrases: phrases.map((p) => ({ label: p.label, startMs: p.startMs, endMs: p.endMs })),
            cues: cues.map((c) => ({ kind: c.kind, slot: c.slot, timeMs: c.timeMs })),
            from,
            startMs: Math.round(startMs),
            audio: clip,
            note: note ?? null,
          },
        };
      }),
  );

  // -------------------------------------------------------------- library_health
  server.registerTool(
    'library_health',
    {
      title: 'Library health check',
      description:
        'Housekeeping report with concrete fixes: duplicate files (with which copy to keep), multiple versions of a song, genre and artist spelling variants, BPMs detected at half/double time, low-bitrate files, ' +
        'tracks untouched for a year, unanalysed tracks and tracks without key or genre. checkFiles=true also finds missing audio files (slower). ' +
        'mergeDuplicates=true adds ready-made mergeTracks changes for edit_library that fold each duplicate into the best copy, keeping cues, playlists, play history, My Tags and play counts. ' +
        'suggestTags=true learns what your My Tags mean (style, tempo, energy, artists) and suggests tags for untagged tracks, plus genres for tracks without one, as addMyTag changes for edit_library.',
      inputSchema: z.object({
        checkFiles: z.boolean().optional(),
        limit: z.number().min(1).max(200).optional(),
        mergeDuplicates: z.boolean().optional().describe('Include edit_library changes that merge duplicates'),
        suggestTags: z.boolean().optional().describe('Suggest My Tags and genres for untagged tracks'),
      }),
      annotations: readOnly,
    },
    async ({ checkFiles, limit, mergeDuplicates, suggestTags: wantTags }) =>
      withLibrary(async (lib) => {
        const lim = limit ?? 25;
        const h = await lib.health({ checkFiles, limit: lim });
        const plCount = (id: string): number => lib.playlistsContaining(id).length;
        const dups = findDuplicates(lib.allTracks(), { playlistCount: plCount, cueCount: (id) => lib.cues(id).length });
        const exact = dups.filter((d) => d.kind === 'exact');
        const versions = dups.filter((d) => d.kind === 'versions');
        const cleanup = cleanupSuggestions(lib.allTracks(), { inAnyPlaylist: (id) => plCount(id) > 0 });
        return ok({
          summary: {
            duplicateGroups: exact.length,
            spareCopies: exact.reduce((a, d) => a + d.tracks.length - 1, 0),
            songsWithSeveralVersions: versions.length,
            unanalysed: h.unanalysed.length,
            noKey: h.noKey.length,
            noGenre: h.noGenre,
            unrated: h.unrated,
            neverPlayed: h.neverPlayed,
            notInAnyPlaylist: h.notInAnyPlaylist,
            missingFiles: h.missingFiles ? h.missingFiles.length : 'not checked (pass checkFiles=true)',
          },
          duplicates: exact.slice(0, lim).map((d) => ({ song: label(d), why: d.why, keep: d.keepId, copies: d.tracks.map((t) => ({ id: t.id, path: t.path, bitrate: t.bitrate, plays: t.playCount, length: Math.round(t.durationSec) })) })),
          versions: versions.slice(0, lim).map((d) => ({ song: label(d), versions: d.tracks.map((t) => ({ id: t.id, title: t.title, length: Math.round(t.durationSec) })) })),
          fixes: cleanup.map((c) => ({ ...c, examples: c.examples.slice(0, Math.min(lim, 8)) })),
          missingFiles: h.missingFiles?.map(brief),
          unanalysed: h.unanalysed.map(brief),
          ...(mergeDuplicates ? mergeChanges(exact, lim) : {}),
          ...(wantTags ? tagChanges(DjBrain.for(lib), lim) : {}),
          note: 'Read-only: nothing was changed. Fix these in Rekordbox, or ask to export a playlist of the affected tracks.' + (mergeDuplicates || wantTags ? ' To apply suggested changes, show them to the user and pass the ones they accept to edit_library.' : ''),
        });
      }),
  );

  // ------------------------------------------------------------------- prompts
  const prompt = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] });

  server.registerPrompt(
    'plan-gig',
    {
      title: 'Plan a gig',
      description: 'Build a full set for an upcoming gig from your library',
      argsSchema: z.object({
        slot: z.string().optional().describe('warm-up, peak time, closing or full night'),
        minutes: z.string().optional().describe('Set length in minutes'),
        vibe: z.string().optional().describe('Venue, crowd or style, e.g. "wedding", "rooftop, deep and groovy"'),
      }),
    },
    ({ slot, minutes, vibe }) =>
      prompt(
        `Help me plan my ${slot ?? ''} set${minutes ? ` of ${minutes} minutes` : ''}${vibe ? ` (vibe: ${vibe})` : ''} using my Rekordbox library.\n` +
          '1. Call library_overview and gig_insights to understand my library and how I usually play.\n' +
          '2. Pick the right venue profile (club, bar, wedding, festival, warmup, afterhours, corporate, rooftop, radio) or shape and BPM range, then call build_set (avoid tracks from my last 2 gigs unless I say otherwise).\n' +
          '3. Call plan_transitions on the result and point out the 2–3 trickiest mixes.\n' +
          '4. Ask if I want to tweak anything, then save it with build_set save=true.',
      ),
  );

  server.registerPrompt(
    'next-track',
    {
      title: 'What should I play next?',
      description: 'Suggestions to follow a track (or whatever you played last)',
      argsSchema: z.object({ track: z.string().optional().describe('Artist - Title; leave empty for the last track played'), energy: z.string().optional().describe('up, down or same') }),
    },
    ({ track, energy }) =>
      prompt(
        `I'm playing ${track ? `"${track}"` : 'the last track in my Rekordbox history'}. Call suggest_next_tracks${track ? '' : ' with track "last"'}${energy ? ` with energy "${energy}"` : ''} and give me your top 3 with a one-line reason each. ` +
          'Then call plan_transitions from my track to your #1 pick and tell me exactly where to mix.',
      ),
  );

  server.registerPrompt(
    'track-request',
    {
      title: 'Someone asked for a track',
      description: 'Find the smoothest way from what is playing to a request',
      argsSchema: z.object({ request: z.string().describe('The requested track, e.g. "Artist - Title"'), tracks: z.string().optional().describe('How many tracks you can take to get there') }),
    },
    ({ request, tracks }) =>
      prompt(
        `Someone just asked for "${request}". Call suggest_next_tracks with track "last" and toward "${request}"${tracks ? ` and steps ${tracks}` : ''}. ` +
          'Give me the best route as a numbered list with one line per mix, mention the alternative if it is close, and warn me if any mix is tricky. If the track is not in my library, say so and suggest the closest thing I do have with search_tracks.',
      ),
  );

  server.registerPrompt(
    'teach-me',
    {
      title: 'Teach me this mix',
      description: 'Why two tracks work together, explained simply',
      argsSchema: z.object({ from: z.string().describe('Outgoing track'), to: z.string().describe('Incoming track') }),
    },
    ({ from, to }) =>
      prompt(
        `Call plan_transitions from "${from}" to "${to}" with explain=true. Teach me like a patient mentor: what the Camelot keys mean here, what pitch change to make and why, ` +
          'where to start the mix and why that phrase, and one thing to practise. Keep it under 200 words and skip jargon unless you explain it.',
      ),
  );

  server.registerPrompt(
    'review-last-gig',
    { title: 'Review my last gig', description: 'What worked, what was rough, and what to try next time' },
    () =>
      prompt(
        'Review my last DJ set. Call gig_insights with session "last", then gig_insights without a session for context. ' +
          'Tell me the shape of the night, the roughest transitions and better alternatives (use suggest_next_tracks), and 3 tracks I should bring back next time.',
      ),
  );

  server.registerPrompt(
    'tidy-library',
    { title: 'Tidy my library', description: 'Find duplicates, bad BPMs, spelling variants and dead weight' },
    () =>
      prompt(
        'Run library_health and give me a prioritised cleanup plan: fix what affects my sets first (wrong BPM octave, missing keys, duplicates in playlists), then tidy-ups. ' +
          'For each item say what to do in Rekordbox. Offer to export playlists of affected tracks so I can fix them in one go.',
      ),
  );

  server.registerPrompt(
    'dig-crates',
    { title: 'Dig through my crates', description: 'Rediscover tracks you forgot about' },
    () =>
      prompt(
        'Call smart_crates and gig_insights. Show me deep cuts, forgotten gems, favourites I have not played lately, and highly rated tracks I have never played out. ' +
          'Pick 10 that work together and build a short set from them with build_set using trackIds.',
      ),
  );
}

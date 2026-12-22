/**
 * The Rekordbox Companion MCP server: a small set of strong, read-only tools
 * over the user's Rekordbox library, plus an in-chat panel (MCP App).
 */
import { readFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/server';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import { registerEditTools } from './edit-tools.js';
import { registerDjTools } from './dj-tools.js';
import { registerReliabilityTools } from './reliability-tools.js';
import { registerGigTools } from './gig-tools.js';
import { registerCrateTools } from './crate-tools.js';
import { registerShareTools } from './share-tools.js';
import { registerPowerTools } from './power-tools.js';
import { registerLibraryTools } from './library-tools.js';
import { registerEaseTools } from './ease-tools.js';
import { SMALL_INSTRUCTIONS, SMALL_REPLY_BUDGET, textOnlyReplies, useSmallTools, type ToolSet } from './tool-sets.js';
import { applySafety, READ_ONLY_INSTRUCTIONS } from './safety.js';
import { registerPlugins } from './plugin-tools.js';
import type { PluginHost } from '@rekordbox-companion/plugin-api/host';
import { SHORT_REPLY_RULES, sayLine, trimModel } from './voice.js';
import {
  DEMO_NOTE,
  diagnoseSetup,
  isDemoLibrary,
  friendlyError,
  readOnlyFromEnv,
  readPrefs,
  withFix,
  type LibraryEditor,
  type LookupOptions,
  problemText,
  reportText,
  RekordboxLibrary,
  SharedStore,
  toPublic,
  type PublicTrack,
  type Track,
  type SearchQuery,
  type ErrorLog,
  type Telemetry,
  type UpdateInfo,
} from '@rekordbox-companion/core';
import { leanJson } from './lean.js';

export const PANEL_URI = 'ui://rekordbox-companion/panel.html';
export const VERSION = '0.4.0';

export interface ServerDeps {
  /** Returns the (lazily opened, auto-refreshed) library. */
  getLibrary: () => Promise<RekordboxLibrary>;
  store: SharedStore;
  /** Returns the library editor (safe writes with backup/undo). Edit tools are only offered when given. */
  getEditor?: () => Promise<LibraryEditor>;
  /** Loads the bundled panel HTML. */
  loadPanel: () => Promise<string>;
  /** Folder for exported playlists (defaults to ~/Music/Rekordbox Companion). */
  exportDir?: string;
  /** The library location override from settings, if any (for setup diagnostics). */
  libraryPath?: string | null;
  log?: (msg: string) => void;
  /** Opt-in usage statistics (does nothing unless the user turned them on). */
  telemetry?: Telemetry;
  /** Recent errors, kept (redacted) for diagnostics reports. */
  errors?: ErrorLog;
  /** Optional "is there a newer version?" check (off when not given). */
  checkUpdate?: () => Promise<UpdateInfo | null>;
  /** Re-opens the library after the DJ picks another one in the panel (library switching is offered when given). */
  switchLibrary?: (dbPath: string | null) => Promise<void>;
  /** Hide every tool that changes a library or USB stick (default: the RBC_READ_ONLY switch). */
  readOnly?: boolean;
  /** Community plugins, already loaded (the plugin tools are offered when given). */
  plugins?: PluginHost;
  /** Where to look for external drives and USB sticks (tests). */
  volumeRoots?: string[];
  /** 'small' offers ten simple tools, for local and weaker models. Default 'full'. */
  tools?: ToolSet;
  /** For the command line: whole replies, never shortened for a model or for the booth. */
  wholeReplies?: boolean;
  /** Home folder to look in for other DJ apps and moved files (tests). */
  home?: string;
  /** Replaces the network call of look_up_tags (tests). */
  lookupFetch?: LookupOptions['fetchImpl'];
}

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function fmtDuration(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** Compact track shape for lists, to keep responses small. */
function brief(t: PublicTrack) {
  return {
    id: t.id,
    artist: t.artist,
    title: t.title,
    bpm: t.bpm,
    key: t.camelot ?? t.key ?? null,
    length: fmtDuration(t.durationSec),
    genre: t.genre || undefined,
    rating: t.rating || undefined,
    plays: t.playCount || undefined,
  };
}

function reply(model: unknown, ui?: Record<string, unknown>, budget?: number): ToolResult {
  return {
    content: [{ type: 'text', text: typeof model === 'string' ? model : leanJson(model, budget) }],
    ...(ui ? { structuredContent: ui } : {}),
  };
}

function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function summarise(tracks: PublicTrack[]) {
  const bpms = tracks.map((t) => t.bpm).filter((b) => b > 0);
  const keys = new Map<string, number>();
  for (const t of tracks) if (t.camelot) keys.set(t.camelot, (keys.get(t.camelot) ?? 0) + 1);
  return {
    tracks: tracks.length,
    duration: fmtDuration(tracks.reduce((a, t) => a + t.durationSec, 0)),
    bpmRange: bpms.length ? [Math.min(...bpms), Math.max(...bpms)] : null,
    topKeys: [...keys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k}×${n}`),
  };
}

const trackRef = z.string().describe('Track id, or text like "Artist - Title" to look it up');

export function createServer(deps: ServerDeps): McpServer {
  const readOnlyMode = deps.readOnly ?? readOnlyFromEnv();
  const small = deps.tools === 'small';
  const ok = (model: unknown, ui?: Record<string, unknown>): ToolResult => reply(model, ui, deps.wholeReplies ? Infinity : small ? SMALL_REPLY_BUDGET : undefined);
  const server = new McpServer(
    { name: 'rekordbox-companion', version: VERSION },
    {
      capabilities: small ? { tools: {} } : { tools: {}, resources: {}, prompts: {} },
      instructions: small ? SMALL_INSTRUCTIONS :
        (readOnlyMode ? READ_ONLY_INSTRUCTIONS : '') +
        "Access to the user's Rekordbox DJ library (tracks, playlists, play history, cues, phrases). " +
        'The user is usually a DJ, not a technical person: use plain words, never file paths or error codes unless asked. ' +
        'On first use, or when the user asks how to get started, call welcome. To use a different library, a library on an external drive, or a USB stick, call switch_library. To try things without Rekordbox, switch_library with use="demo" opens a made-up library; say so when results come from it. ' +
        'If the user says "booth mode", "I\'m mixing" or "keep it short", call companion_settings (shortReplies and/or theme "booth"). When a tool result starts with "Say:", reply with that line in your own words and nothing more. ' +
        'Reading tools never change the library. To change it (playlists, ratings, colours, comments, My Tags), call edit_library to preview, show the user the changes, ' +
        'and only after they agree call apply_library_edit; Rekordbox must be closed, every write is backed up, and undo_library_edit reverts it. ' +
        'Track ids returned by one tool can be passed to others. ' +
        'Keys are Camelot codes (8A = A minor). Energy is 1–10 (from the DJ\'s own Energy tags when present, otherwise estimated from genre and BPM). ' +
        'For sets use build_set (energy-curve planning), then plan_transitions for exact mix points. gig_insights learns from past gigs; smart_crates and library_health help dig and tidy. ' +
        'For something to post, use dj_wrapped (a year in review), share_set (set page and tracklists) or health_score (library score, before and after). ' +
        'If a tool says the library could not be found or opened, or the user asks whether setup worked, call check_setup and relay its "what to do" in plain words. ' +
        'Prefer search_tracks filters over query_library; use query_library only for questions the other tools cannot answer.',
      logger: { debug: () => {}, info: () => {}, warn: (...a: unknown[]) => deps.log?.(a.join(' ')), error: (...a: unknown[]) => deps.log?.(a.join(' ')) },
    } as never,
  );

  applySafety(server, { readOnly: readOnlyMode });
  instrument(server, deps);
  if (!deps.wholeReplies) shortReplies(server, deps);
  textOnlyReplies(server);
  if (small) useSmallTools(server);

  async function withLibrary(fn: (lib: RekordboxLibrary) => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
    try {
      const lib = await deps.getLibrary();
      return await fn(lib);
    } catch (e) {
      const problem = friendlyError(e);
      if (problem.code === 'unexpected') deps.log?.(`tool error: ${(e as Error).stack ?? e}`);
      const demoHint = deps.switchLibrary && NO_LIBRARY.has(problem.code) ? ' No Rekordbox here? Offer the made-up demo library: switch_library with use="demo".' : '';
      return { ...fail(`${problemText(problem)} (Call check_setup to show the user a setup checklist.${demoHint})`), structuredContent: { view: 'problem', problem } };
    }
  }

  async function safeUpdate(): Promise<UpdateInfo | null> {
    try {
      return (await deps.checkUpdate?.()) ?? null;
    } catch {
      return null;
    }
  }

  function resolveTrack(lib: RekordboxLibrary, ref: string): Track | undefined {
    return lib.track(ref) ?? lib.findTrack(ref);
  }

  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
  const uiMeta = { ui: { resourceUri: PANEL_URI } };

  // ------------------------------------------------------------- panel resource
  registerAppResource(server, 'Rekordbox panel', PANEL_URI, { mimeType: RESOURCE_MIME_TYPE, description: 'Track, set and library views' }, async () => ({
    contents: [{ uri: PANEL_URI, mimeType: RESOURCE_MIME_TYPE, text: await deps.loadPanel() }],
  }));

  // ----------------------------------------------------------- library_overview
  registerAppTool(
    server,
    'library_overview',
    {
      title: 'Library overview',
      description: 'Size and shape of the Rekordbox library: track count, hours, genres, BPM range, playlists, recent gigs. Call this first to get oriented.',
      inputSchema: z.object({}),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async () =>
      withLibrary(async (lib) => {
        const stats = lib.stats();
        const recent = lib.histories().slice(0, 5);
        const playlists = lib.playlistList().filter((p) => p.kind !== 'folder').sort((a, b) => b.trackCount - a.trackCount).slice(0, 10);
        const update = await safeUpdate();
        const demo = isDemoLibrary(lib.location.dbPath);
        const model = {
          ...(demo ? { demo: DEMO_NOTE } : {}),
          ...stats,
          recentSessions: recent,
          biggestPlaylists: playlists.map((p) => ({ id: p.id, name: p.name, tracks: p.trackCount })),
          ...(update?.available ? { updateAvailable: `Rekordbox Companion ${update.latest} is available (you have ${update.current}). Download: ${update.url}` } : {}),
        };
        return ok(model, { view: 'overview', demo, stats, recent, playlists, update: update?.available ? update : null });
      }),
  );

  // --------------------------------------------------------------- search_tracks
  registerAppTool(
    server,
    'search_tracks',
    {
      title: 'Search tracks',
      description:
        'Search and filter the library in milliseconds. All filters are optional and combine with AND. ' +
        'Use compatibleWithKey for harmonic mixing, halfDouble to include half/double-time BPMs.',
      inputSchema: z.object({
        text: z.string().optional().describe('Words to match in title, artist, album, genre, label, comment, My Tags'),
        artist: z.string().optional(),
        genre: z.string().optional(),
        label: z.string().optional(),
        bpmMin: z.number().optional(),
        bpmMax: z.number().optional(),
        halfDouble: z.boolean().optional(),
        key: z.string().optional().describe('Exact key: Camelot (8A), classic (Am) or Open Key (1m)'),
        compatibleWithKey: z.string().optional().describe('Only keys that mix well with this key'),
        minRating: z.number().min(0).max(5).optional(),
        color: z.string().optional().describe('Track colour name, e.g. Red'),
        myTag: z.string().optional(),
        playlist: z.string().optional().describe('Restrict to a playlist (id or name)'),
        addedAfter: z.string().optional().describe('YYYY-MM-DD'),
        addedBefore: z.string().optional().describe('YYYY-MM-DD'),
        yearMin: z.number().optional(),
        yearMax: z.number().optional(),
        neverPlayed: z.boolean().optional(),
        playCountMin: z.number().optional(),
        sort: z.enum(['relevance', 'title', 'artist', 'bpm', 'key', 'dateAdded', 'rating', 'playCount', 'duration', 'random']).optional(),
        descending: z.boolean().optional(),
        limit: z.number().min(1).max(200).optional().describe('Default 25'),
        offset: z.number().min(0).optional(),
      }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async (args) =>
      withLibrary((lib) => {
        const { playlist, neverPlayed, ...rest } = args;
        const q: SearchQuery = { ...rest };
        if (playlist) {
          const p = lib.findPlaylist(playlist);
          if (!p) return fail(`No playlist matches "${playlist}".`);
          q.playlistId = p.id;
        }
        if (neverPlayed) q.playCountMax = 0;
        const r = lib.search(q);
        return ok(
          { total: r.total, showing: r.tracks.length, offset: q.offset ?? 0, ...(r.corrected ? { typoCorrected: r.corrected } : {}), tracks: r.tracks.map(brief) },
          { view: 'tracks', title: args.text ? `“${args.text}”` : 'Search results', total: r.total, tracks: r.tracks },
        );
      }),
  );

  // ------------------------------------------------------------------ get_track
  registerAppTool(
    server,
    'get_track',
    {
      title: 'Track details',
      description: 'Everything about one track: metadata, hot cues and memory cues, phrases (intro/verse/chorus/outro with times), beat grid summary, playlists it is in, and play count.',
      inputSchema: z.object({ track: trackRef }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async ({ track }) =>
      withLibrary(async (lib) => {
        const t = resolveTrack(lib, track);
        if (!t) return fail(`No track matches "${track}".`);
        const analysis = await lib.analysis(t.id).catch(() => null);
        const cues = lib.cues(t.id);
        const playlists = lib.playlistsContaining(t.id).map((p) => p.name);
        const bpmChanges = analysis ? new Set(analysis.beats.map((b) => b.bpm)).size : 0;
        const model = {
          ...toPublic(t),
          length: fmtDuration(t.durationSec),
          cues: cues.map((c) => ({ ...c, time: fmtDuration(c.timeMs / 1000) })),
          phrases: analysis?.phrases.map((p) => ({ label: p.label, start: p.startMs !== null ? fmtDuration(p.startMs / 1000) : null, bars: Math.round((p.endBeat - p.startBeat) / 4) })) ?? null,
          mood: analysis?.mood ?? null,
          beatGrid: analysis?.beats.length ? { beats: analysis.beats.length, firstBeatMs: analysis.beats[0]!.timeMs, variableTempo: bpmChanges > 1 } : null,
          playlists,
        };
        return ok(model, { view: 'track', track: toPublic(t), cues, analysis: analysis ? { mood: analysis.mood, phrases: analysis.phrases, waveform: analysis.waveform } : null, playlists });
      }),
  );

  // -------------------------------------------------------------- list_playlists
  server.registerTool(
    'list_playlists',
    {
      title: 'List playlists',
      description: 'The playlist tree (folders, playlists, smart playlists) with track counts.',
      inputSchema: z.object({ flat: z.boolean().optional().describe('Return a flat list instead of a tree') }),
      annotations: readOnly,
    },
    async ({ flat }) => withLibrary((lib) => ok(flat ? lib.playlistList() : lib.playlists())),
  );

  // ---------------------------------------------------------------- get_playlist
  registerAppTool(
    server,
    'get_playlist',
    {
      title: 'Playlist tracks',
      description: 'Tracks of a playlist in order, with a summary (duration, BPM range, common keys). Smart playlists are evaluated from their rules.',
      inputSchema: z.object({ playlist: z.string().describe('Playlist id or name'), limit: z.number().min(1).max(500).optional() }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async ({ playlist, limit }) =>
      withLibrary((lib) => {
        const p = lib.findPlaylist(playlist);
        if (!p) return fail(`No playlist matches "${playlist}".`);
        if (p.kind === 'folder') return ok({ folder: p.name, contains: lib.playlistList().filter((x) => x.parentId === p.id) });
        const tracks = lib.playlistTracks(p.id).map(toPublic);
        const shown = tracks.slice(0, limit ?? 200);
        const note = p.kind === 'smart' ? 'Smart playlist: tracks were computed from its rules and may differ slightly from Rekordbox for rare conditions.' : undefined;
        return ok({ id: p.id, name: p.name, summary: summarise(tracks), note, tracks: shown.map(brief) }, { view: 'tracks', title: p.name, total: tracks.length, tracks: shown, playlistId: p.id, reorderable: !!deps.getEditor && !readOnlyMode && p.kind === 'playlist' && shown.length === tracks.length && tracks.length > 1 });
      }),
  );

  // ---------------------------------------------------------------- play_history
  server.registerTool(
    'play_history',
    {
      title: 'Play history',
      description: 'Past DJ sessions from Rekordbox history. Without a session, lists recent sessions; with one, returns its tracks in play order. Use "last" for the latest session.',
      inputSchema: z.object({ session: z.string().optional().describe('Session id, date (YYYY-MM-DD) or "last"'), limit: z.number().min(1).max(200).optional() }),
      annotations: readOnly,
    },
    async ({ session, limit }) =>
      withLibrary((lib) => {
        const all = lib.histories();
        if (!session) return ok({ sessions: all.slice(0, limit ?? 30), totalSessions: all.length });
        const h = session === 'last' ? all.find((x) => x.trackCount > 0) : all.find((x) => x.id === session || x.date === session || x.name === session);
        if (!h) return fail(`No history session matches "${session}".`);
        const tracks = lib.historyTracks(h.id).map(toPublic);
        return ok({ session: h, summary: summarise(tracks), tracks: tracks.map(brief) });
      }),
  );

  // ------------------------------------------------------------------ saved_sets
  server.registerTool(
    'saved_sets',
    {
      title: 'Saved sets',
      description: 'List saved sets, show one, or make one the active set on the Stream Deck. These live in the Rekordbox Companion folder, never in Rekordbox itself.',
      inputSchema: z.object({ action: z.enum(['list', 'show', 'activate']).optional(), id: z.string().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ action, id }) => {
      const a = action ?? 'list';
      if (a === 'list') {
        const sets = await deps.store.listSets();
        const active = await deps.store.getActive();
        return ok({ sets, activeSetId: active?.setId ?? null });
      }
      if (!id) return fail('Give the set id.');
      const set = await deps.store.getSet(id);
      if (!set) return fail(`No saved set with id "${id}".`);
      if (a === 'activate') {
        await deps.store.setActive(set.id, 0);
        return ok({ activated: set.id, name: set.name });
      }
      return ok(set);
    },
  );

  // --------------------------------------------------------------- query_library
  server.registerTool(
    'query_library',
    {
      title: 'Advanced: read-only SQL',
      description:
        "Run one read-only SQL SELECT against Rekordbox's own tables (djmdContent, djmdPlaylist, djmdSongPlaylist, djmdHistory, djmdSongHistory, djmdCue, djmdArtist, djmdGenre, djmdKey, djmdMyTag, ...). " +
        'BPM is stored ×100. Exclude rows where rb_local_deleted=1. Call with schema=true first to see columns. Max 500 rows, 3s.',
      inputSchema: z.object({ sql: z.string().optional(), schema: z.boolean().optional().describe('Return table/column names instead of running SQL') }),
      annotations: readOnly,
    },
    async ({ sql, schema }) =>
      withLibrary(async (lib) => {
        await lib.ready();
        if (schema || !sql) return ok(lib.schema().filter((t) => /^(djmd|content)/.test(t.table)));
        try {
          return ok(lib.query(sql, [], { maxRows: 500, timeoutMs: 3000 }));
        } catch (e) {
          return fail(`Query failed: ${(e as Error).message}`);
        }
      }),
  );

  // ---------------------------------------------------------------- check_setup
  registerAppTool(
    server,
    'check_setup',
    {
      title: 'Check setup',
      description:
        'Checks that Rekordbox Companion can find and read the Rekordbox library and shows a setup checklist (library found, unlocked, track count, analysis, saved-sets folder). Use it on first run, when the user asks if things are working, or after any tool reports a library problem. Its "what to do" text is written for the user.',
      inputSchema: z.object({}),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async () => {
      let lib = null;
      try {
        lib = await deps.getLibrary();
      } catch {
        // diagnoseSetup explains why
      }
      const report = await diagnoseSetup({ library: lib, path: deps.libraryPath ?? null, companionDir: deps.store.dir });
      report.checks.push({ id: 'mode', label: 'Read-only mode', status: 'ok', detail: readOnlyMode ? 'On: nothing can change your library or USB sticks' : 'Off: changes are previewed, backed up and undoable' });
      const update = await safeUpdate();
      if (update) {
        report.checks.push(
          update.available
            ? { id: 'update', label: 'Updates', status: 'warn', detail: `Version ${update.latest} is available (you have ${update.current}). Download it from ${update.url}` }
            : { id: 'update', label: 'Updates', status: 'ok', detail: `Up to date (${update.current})` },
        );
      }
      if (report.problem) report.problem = withFix(report.problem);
      if (report.problem?.action?.tool === 'check_setup') report.problem.action = undefined; // the checklist has its own "Check again"
      return ok(reportText(report), { view: 'setup', ...report, update });
    },
  );

  const djCtx = { withLibrary, ok, fail, brief, resolveTrack, uiMeta, store: deps.store, exportDir: deps.exportDir, plugins: deps.plugins };
  registerDjTools(server, djCtx);
  registerGigTools(server, djCtx);
  registerCrateTools(server, djCtx);
  registerShareTools(server, djCtx);
  registerPowerTools(server, djCtx, deps.getLibrary);
  if (deps.getEditor) registerEditTools(server, { getLibrary: deps.getLibrary, getEditor: deps.getEditor, exportDir: deps.exportDir, log: deps.log }, PANEL_URI);
  if (deps.getEditor) registerLibraryTools(server, { ...djCtx, getEditor: deps.getEditor, dir: deps.store.dir, log: deps.log, volumeRoots: deps.volumeRoots, home: deps.home, lookupFetch: deps.lookupFetch }, PANEL_URI);
  if (deps.switchLibrary) {
    registerEaseTools(server, { getLibrary: deps.getLibrary, dir: deps.store.dir, libraryPath: deps.libraryPath ?? null, switchLibrary: deps.switchLibrary, volumeRoots: deps.volumeRoots }, PANEL_URI);
  }
  if (deps.plugins) registerPlugins(server, { ...djCtx, plugins: deps.plugins, getEditor: deps.getEditor, readOnlyMode });
  registerReliabilityTools(server, { getLibrary: deps.getLibrary, getEditor: deps.getEditor, log: deps.log, telemetry: deps.telemetry, errors: deps.errors, libraryPath: deps.libraryPath, version: VERSION }, PANEL_URI);

  return server;
}

/**
 * Wraps every tool handler (including MCP App tools, which register through
 * server.registerTool) to count calls for opt-in usage statistics and to keep
 * recent errors for diagnostics. Never changes a result.
 */
function instrument(server: McpServer, deps: ServerDeps): void {
  if (!deps.telemetry && !deps.errors) return;
  const original = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, handler: unknown) => {
    const fn = handler as (...a: unknown[]) => Promise<ToolResult>;
    // Which plugins someone uses is their business: usage counts never name them.
    const counted = String(name).includes('__') ? 'plugin_tool' : String(name);
    const wrapped = async (...args: unknown[]): Promise<ToolResult> => {
      const t0 = performance.now();
      try {
        const res = await fn(...args);
        const pendingInput = !!(res as { inputRequests?: unknown } | undefined)?.inputRequests;
        if (!pendingInput) {
          const err = res?.isError ? (res.content?.[0]?.text ?? '') : undefined;
          void deps.telemetry?.record(counted, !res?.isError, performance.now() - t0, err);
          if (err !== undefined) void deps.errors?.add(String(name), err);
        }
        return res;
      } catch (e) {
        void deps.telemetry?.record(counted, false, performance.now() - t0, (e as Error).message);
        void deps.errors?.add(String(name), (e as Error).message);
        throw e;
      }
    };
    return original(name, config, wrapped);
  };
}

/** Problems that mean there is no Rekordbox library on this computer, where trying the demo makes sense. */
const NO_LIBRARY = new Set(['not-installed', 'never-opened', 'not-found', 'unsupported-os']);

/** Problems a plain retry can fix: the panel button re-runs the same tool. */
const RETRYABLE = new Set(['busy-saving', 'file-locked', 'out-of-memory']);

/**
 * Wraps every tool handler for two ease-of-use features:
 * - a "Try again" button that re-runs the same tool for passing problems;
 * - short replies: when the DJ turned them on, results start with one
 *   voice-friendly line ("Say: …") and long lists are cut to the top few.
 * The panel still gets the full data.
 */
function shortReplies(server: McpServer, deps: ServerDeps): void {
  const dir = deps.store.dir;
  const original = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, handler: unknown) => {
    const fn = handler as (...a: unknown[]) => Promise<ToolResult>;
    const wrapped = async (...args: unknown[]): Promise<ToolResult> => {
      const res = await fn(...args);
      const sc = res?.structuredContent as Record<string, any> | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (res?.isError && sc?.view === 'problem' && sc.problem && RETRYABLE.has(sc.problem.code)) {
        sc.problem = { ...sc.problem, action: { label: 'Try again', tool: String(name), args: (args[0] as Record<string, unknown>) ?? {} } };
      }
      if (!res || name === 'companion_settings' || name === 'track_preview' || !readPrefs(dir).shortReplies) return res;
      const line = sayLine(sc);
      const text = res.content?.[0]?.type === 'text' ? res.content[0].text : '';
      let body = text;
      try {
        body = JSON.stringify(trimModel(JSON.parse(text)));
      } catch {
        // plain text result: keep it
      }
      return { ...res, content: [{ type: 'text', text: `${line ? `Say: ${line}\n` : ''}${SHORT_REPLY_RULES}\n${body}` }, ...(res.content ?? []).slice(1)] };
    };
    return original(name, config, wrapped);
  };
}

export async function defaultPanelLoader(url: URL): Promise<string> {
  try {
    return await readFile(url, 'utf8');
  } catch {
    return '<!doctype html><html><body><p>Panel not built.</p></body></html>';
  }
}

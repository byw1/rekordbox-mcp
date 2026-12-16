/**
 * The Rekordbox Companion MCP server: a small set of strong, read-only tools
 * over the user's Rekordbox library, plus an in-chat panel (MCP App).
 */
import { readFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/server';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import { registerEditTools } from './edit-tools.js';
import {
  diagnoseSetup,
  explainError,
  exportM3u8,
  type LibraryEditor,
  LibraryNotFoundError,
  problemText,
  reportText,
  RekordboxLibrary,
  SharedStore,
  toPublic,
  toSetTrack,
  type PublicTrack,
  type SearchQuery,
  type Track,
} from '@rekordbox-companion/core';

export const PANEL_URI = 'ui://rekordbox-companion/panel.html';
const VERSION = '0.1.0';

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

function fmtBpm(b: number): string {
  return Number.isInteger(b) ? String(b) : b.toFixed(1);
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

function ok(model: unknown, ui?: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text: typeof model === 'string' ? model : JSON.stringify(model) }],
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
  const server = new McpServer(
    { name: 'rekordbox-companion', version: VERSION },
    {
      capabilities: { tools: {}, resources: {} },
      instructions:
        "Access to the user's Rekordbox DJ library (tracks, playlists, play history, cues, phrases). " +
        'Reading tools never change the library. To change it (playlists, ratings, colours, comments, My Tags), call edit_library to preview, show the user the changes, ' +
        'and only after they agree call apply_library_edit; Rekordbox must be closed, every write is backed up, and undo_library_edit reverts it. ' +
        'Track ids returned by one tool can be passed to others. ' +
        'Keys are Camelot codes (8A = A minor). If a tool says the library could not be found or opened, or the user asks whether setup worked, call check_setup and relay its "what to do" in plain words. Prefer search_tracks filters over query_library; use query_library only for questions the other tools cannot answer.',
      logger: { debug: () => {}, info: () => {}, warn: (...a: unknown[]) => deps.log?.(a.join(' ')), error: (...a: unknown[]) => deps.log?.(a.join(' ')) },
    } as never,
  );

  async function withLibrary(fn: (lib: RekordboxLibrary) => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
    try {
      const lib = await deps.getLibrary();
      return await fn(lib);
    } catch (e) {
      const problem = explainError(e);
      if (problem.code === 'unexpected') deps.log?.(`tool error: ${(e as Error).stack ?? e}`);
      return fail(`${problemText(problem)} (Call check_setup to show the user a setup checklist.)`);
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
        const model = { ...stats, recentSessions: recent, biggestPlaylists: playlists.map((p) => ({ id: p.id, name: p.name, tracks: p.trackCount })) };
        return ok(model, { view: 'overview', stats, recent, playlists });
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
          { total: r.total, showing: r.tracks.length, offset: q.offset ?? 0, tracks: r.tracks.map(brief) },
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
        const cues = lib.cues(t.id);
        const analysis = await lib.analysis(t.id).catch(() => null);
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
      description: 'Tracks of a playlist in order, with a summary (duration, BPM range, common keys). Smart playlist contents are not computed yet.',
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
        const note = p.kind === 'smart' ? 'This is a smart playlist; its rules are evaluated inside Rekordbox, so tracks are not listed here yet.' : undefined;
        return ok({ id: p.id, name: p.name, summary: summarise(tracks), note, tracks: shown.map(brief) }, { view: 'tracks', title: p.name, total: tracks.length, tracks: shown });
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

  // --------------------------------------------------------- suggest_next_tracks
  registerAppTool(
    server,
    'suggest_next_tracks',
    {
      title: 'What to play next',
      description: 'Ranks tracks that mix well after a given track: harmonic key moves (Camelot), tempo within a pitch range (half/double time aware), rating and genre.',
      inputSchema: z.object({
        track: trackRef,
        limit: z.number().min(1).max(50).optional(),
        maxTempoShiftPct: z.number().min(0).max(16).optional().describe('Max pitch change in %, default 6'),
        energy: z.enum(['up', 'down', 'same']).optional(),
        playlist: z.string().optional().describe('Only suggest from this playlist (id or name)'),
      }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async ({ track, limit, maxTempoShiftPct, energy, playlist }) =>
      withLibrary((lib) => {
        const t = resolveTrack(lib, track);
        if (!t) return fail(`No track matches "${track}".`);
        let pool: Track[] | undefined;
        if (playlist) {
          const p = lib.findPlaylist(playlist);
          if (!p) return fail(`No playlist matches "${playlist}".`);
          pool = lib.playlistTracks(p.id);
        }
        const s = lib.suggestNext(t.id, { limit: limit ?? 10, maxTempoShiftPct, energy, pool });
        return ok(
          { from: brief(toPublic(t)), suggestions: s.map((x) => ({ ...brief(x.track), score: x.score, why: x.reason })) },
          { view: 'tracks', title: `After ${t.artist ? `${t.artist} – ` : ''}${t.title}`, total: s.length, tracks: s.map((x) => x.track), reasons: Object.fromEntries(s.map((x) => [x.track.id, `${x.keyMove ?? 'key ?'} key · ${x.tempoShiftPct}% pitch`])) },
        );
      }),
  );

  // ------------------------------------------------------------------ build_set
  registerAppTool(
    server,
    'build_set',
    {
      title: 'Build a DJ set',
      description:
        'Plans an ordered set that flows harmonically and in tempo, starting from a seed track. Optionally draw only from a playlist and steer the BPM toward a target. ' +
        'With save=true the set is saved for the Stream Deck plugin and as a playlist file the user can import into Rekordbox (File → Import → Playlist). ' +
        'Pass explicit trackIds instead of a seed to save a set you curated yourself.',
      inputSchema: z.object({
        name: z.string().optional().describe('Name for the set'),
        seed: z.string().optional().describe('First track (id or "Artist - Title")'),
        length: z.number().min(2).max(60).optional().describe('Number of tracks, default 12'),
        playlist: z.string().optional().describe('Only use tracks from this playlist'),
        bpmEnd: z.number().optional().describe('Steer toward this BPM by the end'),
        maxTempoShiftPct: z.number().min(0).max(16).optional(),
        trackIds: z.array(z.string()).optional().describe('Use exactly these tracks in this order'),
        save: z.boolean().optional().describe('Save for Stream Deck and export an importable playlist file'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: uiMeta,
    },
    async (args) =>
      withLibrary(async (lib) => {
        let tracks: Track[];
        if (args.trackIds?.length) {
          tracks = args.trackIds.map((id) => lib.track(id)).filter((t): t is Track => !!t);
          if (!tracks.length) return fail('None of those track ids exist.');
        } else {
          if (!args.seed) return fail('Give a seed track (or a list of trackIds).');
          const seed = resolveTrack(lib, args.seed);
          if (!seed) return fail(`No track matches "${args.seed}".`);
          let poolIds: string[] | undefined;
          if (args.playlist) {
            const p = lib.findPlaylist(args.playlist);
            if (!p) return fail(`No playlist matches "${args.playlist}".`);
            poolIds = lib.playlistTracks(p.id).map((t) => t.id);
          }
          tracks = lib.planSet({ seedId: seed.id, length: args.length ?? 12, poolIds, bpmEnd: args.bpmEnd, maxTempoShiftPct: args.maxTempoShiftPct });
        }
        const pub = tracks.map(toPublic);
        const name = args.name ?? `Set ${new Date().toISOString().slice(0, 10)}`;
        let saved: { id: string; playlistFile: string } | undefined;
        if (args.save) {
          const set = await deps.store.saveSet(name, pub.map(toSetTrack));
          await deps.store.setActive(set.id, 0);
          const file = await exportM3u8(set, deps.exportDir);
          saved = { id: set.id, playlistFile: file };
        }
        const transitions = pub.slice(1).map((t, i) => {
          const prev = pub[i]!;
          return `${prev.camelot ?? '?'} → ${t.camelot ?? '?'} · ${fmtBpm(prev.bpm)} → ${fmtBpm(t.bpm)} BPM`;
        });
        return ok(
          { name, summary: summarise(pub), tracks: pub.map(brief), transitions, saved, note: saved ? 'Saved. It is now the active set on the Stream Deck. To get it into Rekordbox: File → Import → Import Playlist and pick the playlistFile.' : 'Not saved. Call again with save=true to keep it.' },
          { view: 'set', name, tracks: pub, transitions, saved: saved ?? null, summary: summarise(pub) },
        );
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

  // -------------------------------------------------------------- library_health
  server.registerTool(
    'library_health',
    {
      title: 'Library health check',
      description: 'Housekeeping report: likely duplicates, unanalysed tracks, tracks without key or genre, unrated, never played, not in any playlist. checkFiles=true also finds missing audio files (slower).',
      inputSchema: z.object({ checkFiles: z.boolean().optional(), limit: z.number().min(1).max(200).optional() }),
      annotations: readOnly,
    },
    async ({ checkFiles, limit }) =>
      withLibrary(async (lib) => {
        const h = await lib.health({ checkFiles, limit: limit ?? 25 });
        return ok({
          ...h,
          missingFiles: h.missingFiles?.map(brief) ?? 'not checked (pass checkFiles=true)',
          duplicates: h.duplicates.map((d) => ({ artist: d.artist, title: d.title, copies: d.tracks.map((t) => ({ id: t.id, path: t.path, bitrate: t.bitrate, plays: t.playCount })) })),
          unanalysed: h.unanalysed.map(brief),
          noKey: h.noKey.map(brief),
        });
      }),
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
      withLibrary((lib) => {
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
      return ok(reportText(report), { view: 'setup', ...report });
    },
  );

  if (deps.getEditor) registerEditTools(server, { getLibrary: deps.getLibrary, getEditor: deps.getEditor, exportDir: deps.exportDir, log: deps.log }, PANEL_URI);

  return server;
}

export async function defaultPanelLoader(url: URL): Promise<string> {
  try {
    return await readFile(url, 'utf8');
  } catch {
    return '<!doctype html><html><body><p>Panel not built.</p></body></html>';
  }
}

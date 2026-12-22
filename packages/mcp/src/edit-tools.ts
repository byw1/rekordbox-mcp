/**
 * Tools that change the Rekordbox library, all through the core LibraryEditor:
 * preview first (nothing written), then apply after the user confirms (only
 * while Rekordbox is closed, with a verified backup), and undo any time.
 * Plus Rekordbox XML export (always safe) and import (into a new folder).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { acceptedContent, inputRequired, type McpServer } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import {
  EditError,
  explainEditError,
  exportRekordboxXml,
  parseRekordboxXml,
  planXmlImport,
  runNaturalQuery,
  type EditOp,
  type EditPlan,
  type LibraryEditor,
  type RekordboxLibrary,
} from '@rekordbox-companion/core';
import { leanJson } from './lean.js';

export interface EditToolDeps {
  getLibrary: () => Promise<RekordboxLibrary>;
  getEditor: () => Promise<LibraryEditor>;
  exportDir?: string;
  log?: (msg: string) => void;
}

export type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const ok = (model: unknown, ui?: Record<string, unknown>): ToolResult => ({
  content: [{ type: 'text', text: typeof model === 'string' ? model : leanJson(model) }],
  ...(ui ? { structuredContent: ui } : {}),
});
const fail = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

const ids = z.array(z.string()).min(1).max(5000).describe('Track ids (from search_tracks / get_playlist)');
const plRef = z.string().describe('Playlist or folder id, or its exact name');

export const editOpSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('createPlaylist'),
    name: z.string().min(1),
    parent: z.string().nullable().optional().describe('Folder id/name (or the ref of a folder created earlier in this batch); omit for top level'),
    folder: z.boolean().optional().describe('Create a folder instead of a playlist'),
    trackIds: z.array(z.string()).optional(),
    ref: z.string().optional().describe('Label so later changes in this batch can refer to it'),
  }),
  z.object({ op: z.literal('renamePlaylist'), playlist: plRef, name: z.string().min(1) }),
  z.object({ op: z.literal('deletePlaylist'), playlist: plRef }),
  z.object({ op: z.literal('movePlaylist'), playlist: plRef, parent: z.string().nullable().optional().describe('Destination folder; null for top level; omit to stay'), position: z.number().int().min(1).optional() }),
  z.object({ op: z.literal('addTracks'), playlist: plRef, trackIds: ids, position: z.number().int().min(1).optional().describe('1-based; default end'), allowDuplicates: z.boolean().optional() }),
  z.object({ op: z.literal('removeTracks'), playlist: plRef, trackIds: ids }),
  z.object({ op: z.literal('reorderPlaylist'), playlist: plRef, trackIds: ids.describe('Every track of the playlist, in the new order') }),
  z.object({ op: z.literal('setRating'), trackIds: ids, rating: z.number().int().min(0).max(5) }),
  z.object({ op: z.literal('setColor'), trackIds: ids, color: z.string().nullable().describe('Pink, Red, Orange, Yellow, Green, Aqua, Blue, Purple, or null to clear') }),
  z.object({ op: z.literal('setComment'), trackIds: ids, comment: z.string() }),
  z.object({ op: z.literal('addMyTag'), trackIds: ids, tag: z.string().min(1), group: z.string().optional().describe('My Tag group (column) for a new tag') }),
  z.object({ op: z.literal('removeMyTag'), trackIds: ids, tag: z.string().min(1) }),
  z.object({ op: z.literal('mergeTracks'), keep: z.string().describe('The copy to keep (library_health suggests one)'), remove: ids.describe('Duplicate copies to fold into it') }),
  z.object({ op: z.literal('setGenre'), trackIds: ids, genre: z.string().nullable().describe('Genre name (created if new; matched ignoring case and dashes); null or "" clears') }),
  z.object({ op: z.literal('setYear'), trackIds: ids, year: z.number().int().min(1900).max(2100).nullable().describe('Release year; null clears') }),
  z.object({ op: z.literal('setLabel'), trackIds: ids, label: z.string().nullable().describe('Record label (created if new); null clears') }),
  z.object({ op: z.literal('renameGenre'), from: z.string().min(1).describe('Genre to retag (spelling variants included)'), to: z.string().min(1) }),
  z.object({ op: z.literal('ensureFolder'), path: z.string().min(1).describe('Folder path like "Gigs/2026/December"; missing folders are created'), ref: z.string().optional() }),
  z.object({ op: z.literal('sortFolder'), folder: z.string().nullable().optional().describe('Folder id, name or path; omit for the top level'), descending: z.boolean().optional(), foldersFirst: z.boolean().optional() }),
  z.object({
    op: z.literal('setCue'),
    trackId: z.string(),
    slot: z.string().describe('Hot cue A–H (replaces what is there) or "memory" (adds a memory cue)'),
    timeMs: z.number().int().min(0),
    loopEndMs: z.number().int().positive().nullable().optional().describe('Make it a loop ending here'),
    comment: z.string().max(200).optional(),
  }),
  z.object({ op: z.literal('deleteCue'), trackId: z.string(), slot: z.string().optional().describe('Hot cue A–H'), timeMs: z.number().int().min(0).optional().describe('Memory cue near this time'), all: z.enum(['hot', 'memory', 'all']).optional() }),
]);

const confirmSchema = (label: string) => z.object({ confirm: z.boolean().describe(label) });

type Confirmation = 'yes' | 'no' | 'unsupported' | { pending: ToolResult };

/**
 * Asks the user to confirm through MCP elicitation when the client supports
 * it: multi-round-trip on the 2026-07-28 protocol, a direct request on older
 * ones. Clients without elicitation fall back to their own tool approval
 * (these tools are marked destructive, so hosts ask before running them).
 */
export async function confirm(server: McpServer, ctx: unknown, message: string, label = 'Write these changes to Rekordbox'): Promise<Confirmation> {
  const req = (ctx as { mcpReq?: Record<string, unknown> } | undefined)?.mcpReq ?? {};
  const envelope = req.envelope as { clientCapabilities?: { elicitation?: unknown } } | undefined;
  try {
    if (envelope) {
      if (!envelope.clientCapabilities?.elicitation) return 'unsupported';
      const responses = req.inputResponses as Record<string, unknown> | undefined;
      if (responses && 'confirm' in responses) {
        return acceptedContent(responses, 'confirm', confirmSchema(label))?.confirm === true ? 'yes' : 'no';
      }
      const pending = inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message, requestedSchema: confirmSchema(label) }) } });
      return { pending: pending as unknown as ToolResult };
    }
    const caps = (server.server as unknown as { getClientCapabilities?: () => { elicitation?: unknown } | undefined }).getClientCapabilities?.();
    if (!caps?.elicitation || typeof req.elicitInput !== 'function') return 'unsupported';
    const res = (await (req.elicitInput as (p: unknown) => Promise<{ action: string; content?: { confirm?: boolean } }>)({
      message,
      requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: label } }, required: ['confirm'] },
    })) ?? { action: 'cancel' };
    return res.action === 'accept' && res.content?.confirm === true ? 'yes' : 'no';
  } catch {
    return 'unsupported';
  }
}

/** What Claude sees of a preview. Long previews are cut; the panel still shows every change. */
export function planModel(plan: EditPlan, maxChanges = Infinity) {
  return {
    planId: plan.id,
    summary: plan.summary,
    changes: plan.changes.slice(0, maxChanges).map((c) => `${c.action}: ${c.target}${c.before !== undefined ? ` (was ${c.before})` : ''}${c.after !== undefined ? ` → ${c.after}` : ''}`),
    moreChanges: plan.changes.length > maxChanges ? plan.changes.length - maxChanges : undefined,
    warnings: plan.warnings.length ? plan.warnings : undefined,
    rekordboxOpen: plan.rekordboxRunning,
    next: plan.changes.length
      ? `Nothing has been written yet. Show the user these changes; when they agree, call apply_library_edit with planId "${plan.id}".` +
        (plan.rekordboxRunning ? ' Rekordbox is open right now: the user must close it before applying.' : '')
      : 'Nothing to change.',
  };
}

/** Runs a write tool; any failure comes back in plain English with a one-click fix for the panel. */
export async function guardEdit(fn: () => Promise<ToolResult>, log?: (msg: string) => void, fixCtx: { planId?: string; editId?: string } = {}): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof EditError)) log?.(`edit tool error: ${(e as Error).stack ?? e}`);
    const problem = explainEditError(e, fixCtx);
    const text = problem.fix ? `${problem.title} ${problem.fix}` : problem.title;
    return { ...fail(text), structuredContent: { view: 'problem', problem } };
  }
}

export const previewUi = (plan: EditPlan, title: string) => ({ view: 'changes', title, plan });

export function registerEditTools(server: McpServer, deps: EditToolDeps, panelUri: string): void {
  const uiMeta = { ui: { resourceUri: panelUri } };
  const write = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
  const previewOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

  const guard = (fn: () => Promise<ToolResult>, fixCtx?: { planId?: string; editId?: string }) => guardEdit(fn, deps.log, fixCtx);

  // ------------------------------------------------------------- edit_library
  registerAppTool(
    server,
    'edit_library',
    {
      title: 'Preview library changes',
      description:
        'Stage changes to the Rekordbox library and show a preview of exactly what will change. Writes NOTHING: ' +
        'after the user agrees, call apply_library_edit with the returned planId. Changes: createPlaylist (or folder, optionally with tracks), ' +
        'renamePlaylist, deletePlaylist, movePlaylist, addTracks, removeTracks, reorderPlaylist, setRating, setColor, setComment, addMyTag, removeMyTag, ' +
        'setGenre, setYear, setLabel, renameGenre (merge spelling variants), ensureFolder (folder path like "Gigs/2026", created as needed), sortFolder (A–Z), setCue and deleteCue (hot cues A–H, memory cues, loops; also updates the analysis files). ' +
        'Batch related changes into one call; use "ref" on a created folder and pass it as "parent" of later creates; "parent" also takes a folder path. For cues at a bar or phrase, use edit_cues.',
      inputSchema: z.object({ changes: z.array(editOpSchema).min(1).max(200) }),
      annotations: previewOnly,
      _meta: uiMeta,
    },
    async ({ changes }) =>
      guard(async () => {
        const editor = await deps.getEditor();
        const plan = await editor.preview(changes as EditOp[]);
        return ok(planModel(plan), previewUi(plan, 'Preview changes'));
      }),
  );

  // ------------------------------------------------------- apply_library_edit
  registerAppTool(
    server,
    'apply_library_edit',
    {
      title: 'Apply library changes',
      description:
        "Writes a previewed change set (from edit_library or import_rekordbox_xml) to the Rekordbox library. Only call after the user has seen the preview and agreed. " +
        'Rekordbox must be closed. A verified backup is taken first; undo_library_edit reverts it.',
      inputSchema: z.object({ planId: z.string() }),
      annotations: write,
      _meta: uiMeta,
    },
    async ({ planId }, ctx) =>
      guard(async () => {
        const editor = await deps.getEditor();
        const plan = editor.getPlan(planId);
        if (!plan) return fail(`No pending preview "${planId}". Preview the changes again with edit_library.`);
        const answer = await confirm(server, ctx, `Write ${plan.changes.length} change${plan.changes.length === 1 ? '' : 's'} to your Rekordbox library? (${plan.summary}) A backup is made first and you can undo.`);
        if (typeof answer === 'object') return answer.pending;
        if (answer === 'no') return ok({ applied: false, message: 'Cancelled. Nothing was changed.' });
        const rec = await editor.apply(planId);
        const lib = await deps.getLibrary();
        await lib.refresh();
        const model = {
          applied: true,
          editId: rec.id,
          summary: rec.summary,
          changes: rec.changes.length,
          backup: rec.backupDir,
          message: 'Done. Open Rekordbox to see the changes. To revert, call undo_library_edit.',
        };
        return ok(model, { view: 'applied', record: { id: rec.id, summary: rec.summary, changes: rec.changes, appliedAt: rec.appliedAt } });
      }, { planId }),
  );

  // ------------------------------------------------------- undo_library_edit
  registerAppTool(
    server,
    'undo_library_edit',
    {
      title: 'Undo library changes',
      description:
        'Reverts the library to how it was before an edit made with apply_library_edit (default: the latest one; undoing an older edit also reverts the later ones). ' +
        'Rekordbox must be closed. Refuses if Rekordbox changed the library since, unless force=true (which would also discard those newer changes; ask the user first).',
      inputSchema: z.object({ editId: z.string().optional(), force: z.boolean().optional() }),
      annotations: write,
      _meta: uiMeta,
    },
    async ({ editId, force }, ctx) =>
      guard(async () => {
        const editor = await deps.getEditor();
        if (force) {
          const answer = await confirm(server, ctx, 'Rekordbox changed the library after the edit. Undo anyway and lose those newer changes?');
          if (typeof answer === 'object') return answer.pending;
          if (answer === 'no') return ok({ undone: false, message: 'Cancelled. Nothing was changed.' });
        }
        const r = await editor.undo({ id: editId, force });
        await (await deps.getLibrary()).refresh();
        const model = { undone: r.undone.map((u) => ({ editId: u.id, summary: u.summary, appliedAt: u.appliedAt })), safetyBackup: r.safetyBackup, message: 'Reverted. Open Rekordbox to see the library as it was.' };
        return ok(model, { view: 'undone', undone: model.undone });
      }, { editId: editId ?? '' }),
  );

  // ------------------------------------------------------------ edit_history
  registerAppTool(
    server,
    'edit_history',
    {
      title: 'Library edit history',
      description:
        'Edits made to the Rekordbox library through this extension (newest first), whether each can be undone, where backups are kept, and whether Rekordbox is open (it must be closed to write). ' +
        'Shows an undo timeline in the panel where the DJ can roll back to any point with one tap.',
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta,
    },
    async ({ limit }) =>
      guard(async () => {
        const editor = await deps.getEditor();
        const status = await editor.status();
        const history = (await editor.history()).reverse().slice(0, limit ?? 20);
        const edits = history.map((h) => ({ editId: h.id, appliedAt: h.appliedAt, summary: h.summary, changes: h.changes.length, undone: !!h.undoneAt, undoneAt: h.undoneAt ?? null }));
        return ok(
          { rekordboxOpen: status.rekordboxRunning, backupsFolder: status.backupsDir, edits },
          { view: 'history', rekordboxOpen: status.rekordboxRunning, edits },
        );
      }),
  );

  // ----------------------------------------------------- export_rekordbox_xml
  server.registerTool(
    'export_rekordbox_xml',
    {
      title: 'Export Rekordbox XML',
      description:
        'Writes playlists (with their tracks, ratings, colours and cues) to a rekordbox.xml file. Safe any time, even with Rekordbox open: it never touches the library. ' +
        'The user can load it in Rekordbox via Preferences → Advanced → Database → "rekordbox xml", then drag playlists in from the sidebar. Also good for backups or moving playlists to another computer.',
      inputSchema: z.object({
        playlists: z.array(z.string()).optional().describe('Playlist/folder ids or names; omit for every playlist'),
        fileName: z.string().optional(),
        cues: z.boolean().optional().describe('Include hot/memory cues (default true)'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ playlists, fileName, cues }) =>
      guard(async () => {
        const lib = await deps.getLibrary();
        let playlistIds: string[] | undefined;
        if (playlists?.length) {
          playlistIds = [];
          for (const ref of playlists) {
            const p = lib.findPlaylist(ref);
            if (!p) return fail(`No playlist matches "${ref}".`);
            playlistIds.push(p.id);
          }
        }
        const out = exportRekordboxXml(lib, { playlistIds, cues });
        const dir = deps.exportDir ?? join(homedir(), 'Music', 'Rekordbox Companion');
        await mkdir(dir, { recursive: true });
        const base = (fileName ?? `rekordbox-${new Date().toISOString().slice(0, 10)}`).replace(/[^\w .-]+/g, '-').replace(/\.xml$/i, '');
        const file = join(dir, `${base}.xml`);
        await writeFile(file, out.xml, 'utf8');
        return ok({
          file,
          playlists: out.playlists,
          tracks: out.tracks,
          howToOpen: 'In Rekordbox: Preferences → Advanced → Database → rekordbox xml → choose this file. Then show "rekordbox xml" in the sidebar (View → Show tree view) and drag the playlists into your collection.',
        });
      }),
  );

  // ----------------------------------------------------- import_rekordbox_xml
  registerAppTool(
    server,
    'import_rekordbox_xml',
    {
      title: 'Import playlists from Rekordbox XML',
      description:
        'Reads a rekordbox.xml file (from Rekordbox, another DJ app, or an export/backup) and previews recreating its playlists inside a new folder, matching tracks already in the library by file path, then by artist + title. ' +
        'Writes nothing; call apply_library_edit with the returned planId once the user agrees. Tracks not in the library are listed, not added.',
      inputSchema: z.object({
        path: z.string().describe('Path to the .xml file'),
        folderName: z.string().optional().describe('Name of the new folder to put the playlists in'),
        only: z.array(z.string()).optional().describe('Only these playlists/folders (by name)'),
      }),
      annotations: previewOnly,
      _meta: uiMeta,
    },
    async ({ path, folderName, only }) =>
      guard(async () => {
        const p = path.trim().replace(/^~(?=$|[\\/])/, homedir());
        let text: string;
        try {
          text = await readFile(p, 'utf8');
        } catch {
          return fail(`Couldn't read "${path}".`);
        }
        let parsed;
        try {
          parsed = parseRekordboxXml(text);
        } catch (e) {
          return fail((e as Error).message);
        }
        const lib = await deps.getLibrary();
        const imp = planXmlImport(parsed, lib, { folderName, only });
        if (!imp.playlists) return fail(only?.length ? `No playlists called ${only.map((o) => `"${o}"`).join(', ')} in that file.` : 'That file has no playlists.');
        const editor = await deps.getEditor();
        const plan = await editor.preview(imp.ops);
        const unmatched = imp.unmatched.slice(0, 50).map((u) => `${u.playlist}: ${u.artist ? `${u.artist} – ` : ''}${u.title || u.path}`);
        return ok(
          { ...planModel(plan), playlists: imp.playlists, matchedTracks: imp.matched, notInLibrary: imp.unmatched.length, notInLibraryExamples: unmatched.length ? unmatched : undefined },
          { ...previewUi(plan, 'Import from Rekordbox XML'), unmatched: imp.unmatched.length },
        );
      }),
  );
  // -------------------------------------------------------------- retag_tracks
  registerAppTool(
    server,
    'retag_tracks',
    {
      title: 'Bulk retag tracks',
      description:
        'Bulk retagging in one previewed change: pick tracks by a plain-English query (same grammar as find_tracks), a playlist, a current genre, or ids, ' +
        'then set the genre, add/remove a My Tag, set rating, colour or comment for all of them. Writes NOTHING: returns a preview and planId for apply_library_edit. ' +
        'With suggestGenreFixes=true it instead lists genre spelling variants ("Tech-House", "tech house") and the renameGenre changes that would merge them.',
      inputSchema: z.object({
        query: z.string().optional().describe('e.g. "afro house 118-124 added this year"'),
        playlist: z.string().optional(),
        fromGenre: z.string().optional().describe('Every track with this genre (and its spelling variants)'),
        trackIds: z.array(z.string()).max(5000).optional(),
        set: z
          .object({
            genre: z.string().nullable().optional(),
            addMyTag: z.string().optional(),
            myTagGroup: z.string().optional(),
            removeMyTag: z.string().optional(),
            rating: z.number().int().min(0).max(5).optional(),
            color: z.string().nullable().optional(),
            comment: z.string().optional(),
          })
          .optional(),
        suggestGenreFixes: z.boolean().optional(),
      }),
      annotations: previewOnly,
      _meta: uiMeta,
    },
    async ({ query, playlist, fromGenre, trackIds, set, suggestGenreFixes }) =>
      guard(async () => {
        const lib = await deps.getLibrary();
        if (suggestGenreFixes) {
          const key = (x: string) => x.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[\s\-_/&.]+/g, '');
          const counts = new Map<string, Map<string, number>>();
          for (const t of lib.allTracks()) {
            if (!t.genre || t.isSample) continue;
            const m = counts.get(key(t.genre)) ?? counts.set(key(t.genre), new Map()).get(key(t.genre))!;
            m.set(t.genre, (m.get(t.genre) ?? 0) + 1);
          }
          const groups = [...counts.values()].filter((m) => m.size > 1).map((m) => [...m.entries()].sort((a, b) => b[1] - a[1]));
          return ok({
            variants: groups.map((g) => ({ keep: g[0]![0], merge: g.slice(1).map(([name, n]) => `${name} (${n})`) })),
            changes: groups.flatMap((g) => g.slice(1).map(([name]) => ({ op: 'renameGenre', from: name, to: g[0]![0] }))),
            next: groups.length ? 'Show these to the user; pass the ones they accept to edit_library.' : 'No genre spelling variants found.',
          });
        }
        if (!set || !Object.values(set).some((v) => v !== undefined)) return fail('Say what to change with "set" (genre, addMyTag, removeMyTag, rating, color or comment).');
        let ids: string[] = [];
        const why: string[] = [];
        if (trackIds?.length) {
          ids = trackIds;
          why.push(`${trackIds.length} given tracks`);
        } else if (playlist) {
          const p = lib.findPlaylist(playlist);
          if (!p) return fail(`No playlist matches "${playlist}".`);
          ids = lib.playlistTracks(p.id).map((t) => t.id);
          why.push(`playlist "${p.name}"`);
        } else if (fromGenre) {
          const key = (x: string) => x.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[\s\-_/&.]+/g, '');
          ids = lib.allTracks().filter((t) => !t.isSample && t.genre && key(t.genre) === key(fromGenre)).map((t) => t.id);
          why.push(`genre "${fromGenre}"`);
        } else if (query) {
          const r = runNaturalQuery(lib, query, { limit: 5000 });
          ids = r.tracks.map((t) => t.id);
          why.push(...r.understood);
          if (r.total > ids.length) return fail(`That matches ${r.total} tracks; narrow it down (5000 at most per change).`);
        } else return fail('Pick the tracks with query, playlist, fromGenre or trackIds.');
        if (!ids.length) return fail(`No tracks matched (${why.join(', ') || 'nothing given'}).`);
        const ops: EditOp[] = [];
        if (set.genre !== undefined) ops.push({ op: 'setGenre', trackIds: ids, genre: set.genre });
        if (set.addMyTag) ops.push({ op: 'addMyTag', trackIds: ids, tag: set.addMyTag, group: set.myTagGroup });
        if (set.removeMyTag) ops.push({ op: 'removeMyTag', trackIds: ids, tag: set.removeMyTag });
        if (set.rating !== undefined) ops.push({ op: 'setRating', trackIds: ids, rating: set.rating });
        if (set.color !== undefined) ops.push({ op: 'setColor', trackIds: ids, color: set.color });
        if (set.comment !== undefined) ops.push({ op: 'setComment', trackIds: ids, comment: set.comment });
        const plan = await (await deps.getEditor()).preview(ops);
        return ok({ ...planModel(plan), selected: { tracks: ids.length, by: why } }, previewUi(plan, 'Retag tracks'));
      }),
  );

  // ----------------------------------------------------------------- edit_cues
  const cueAt = z
    .object({
      ms: z.number().int().min(0).optional().describe('Time in milliseconds'),
      bar: z.number().int().min(1).optional().describe('Bar number from the beat grid (1 = first downbeat)'),
      beat: z.number().int().min(1).optional().describe('Beat number from the beat grid'),
      phrase: z.string().optional().describe('Phrase label from Rekordbox phrase analysis, e.g. "Intro", "Chorus", "Down 2" (2nd Down)'),
    })
    .describe('Where: one of ms, bar, beat or phrase');
  registerAppTool(
    server,
    'edit_cues',
    {
      title: 'Edit hot cues and memory cues',
      description:
        'Previews cue changes for a track: set hot cues A–H (replacing what is in the slot), add memory cues, make loops, delete cues. Positions can be bars, beats or phrases ' +
        '(from the beat grid and phrase analysis) or milliseconds, and snap to the nearest beat. Writes NOTHING: returns a preview and planId for apply_library_edit. ' +
        "When applied, the cues are written to the library and to the track's analysis files (.DAT/.EXT, which CDJs read), each backed up and verified; undo_library_edit restores both.",
      inputSchema: z.object({
        track: z.string().describe('Track id or "Artist - Title"'),
        set: z
          .array(z.object({ slot: z.string().describe('A–H or "memory"'), at: cueAt, loopBeats: z.number().positive().max(512).optional(), comment: z.string().max(200).optional() }))
          .max(16)
          .optional(),
        remove: z.array(z.object({ slot: z.string().optional(), atMs: z.number().int().min(0).optional(), all: z.enum(['hot', 'memory', 'all']).optional() })).max(16).optional(),
        snap: z.boolean().optional().describe('Snap ms positions to the nearest beat (default true)'),
      }),
      annotations: previewOnly,
      _meta: uiMeta,
    },
    async ({ track, set, remove, snap }) =>
      guard(async () => {
        const lib = await deps.getLibrary();
        const t = lib.track(track) ?? lib.findTrack(track);
        if (!t) return fail(`No track matches "${track}".`);
        if (!set?.length && !remove?.length) return fail('Give cues to set or remove.');
        const a = await lib.analysis(t.id).catch(() => null);
        const beats = a?.beats ?? [];
        const beatMs = (i: number): number | null => {
          if (!beats.length) return null;
          if (i < beats.length) return beats[i]!.timeMs;
          const last = beats[beats.length - 1]!;
          return Math.round(last.timeMs + ((i - beats.length + 1) * 60000) / (last.bpm || t.bpm || 120));
        };
        const nearestBeat = (ms: number): number => {
          let best = 0;
          for (let i = 0; i < beats.length; i++) if (Math.abs(beats[i]!.timeMs - ms) < Math.abs(beats[best]!.timeMs - ms)) best = i;
          return best;
        };
        const resolveAt = (at: z.infer<typeof cueAt>): { ms: number; beat: number | null } => {
          if (at.phrase) {
            const m = /^(.*?)(?:\s+(\d+))?$/.exec(at.phrase.trim())!;
            const hits = (a?.phrases ?? []).filter((p) => p.label.toLowerCase() === m[1]!.toLowerCase() || p.label.toLowerCase().startsWith(m[1]!.toLowerCase()));
            const p = hits[(Number(m[2] ?? 1) || 1) - 1];
            if (!p || p.startMs === null) throw new EditError(`No phrase "${at.phrase}" in this track's analysis${a?.phrases.length ? ` (phrases: ${[...new Set(a.phrases.map((x) => x.label))].join(', ')})` : ''}.`);
            return { ms: p.startMs, beat: p.startBeat - 1 };
          }
          if (at.bar !== undefined || at.beat !== undefined) {
            if (!beats.length) throw new EditError('This track has no beat grid; give the position in ms.');
            let idx: number;
            if (at.bar !== undefined) {
              const first = Math.max(0, beats.findIndex((b) => b.beat === 1));
              idx = first + (at.bar - 1) * 4;
            } else idx = at.beat! - 1;
            return { ms: beatMs(idx)!, beat: idx };
          }
          if (at.ms === undefined) throw new EditError('Each cue needs a position: ms, bar, beat or phrase.');
          if (snap !== false && beats.length) {
            const i = nearestBeat(at.ms);
            return { ms: beats[i]!.timeMs, beat: i };
          }
          return { ms: at.ms, beat: beats.length ? nearestBeat(at.ms) : null };
        };
        const ops: EditOp[] = [];
        for (const r of remove ?? []) ops.push({ op: 'deleteCue', trackId: t.id, slot: r.slot, timeMs: r.atMs, all: r.all });
        for (const c of set ?? []) {
          const pos = resolveAt(c.at);
          let loopEndMs: number | null = null;
          if (c.loopBeats) {
            const end = pos.beat !== null && Number.isInteger(c.loopBeats) ? beatMs(pos.beat + c.loopBeats) : null;
            loopEndMs = end ?? Math.round(pos.ms + (c.loopBeats * 60000) / (t.bpm || 120));
          }
          ops.push({ op: 'setCue', trackId: t.id, slot: c.slot, timeMs: Math.round(pos.ms), loopEndMs, comment: c.comment });
        }
        const plan = await (await deps.getEditor()).preview(ops);
        return ok({ ...planModel(plan), currentCues: lib.cues(t.id).map((c) => ({ slot: c.slot ?? 'memory', ms: c.timeMs, loopEndMs: c.loopEndMs ?? undefined, comment: c.comment || undefined })) }, previewUi(plan, `Cues: ${t.artist ? `${t.artist} – ` : ''}${t.title}`));
      }),
  );
}

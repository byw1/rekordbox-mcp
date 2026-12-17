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

type ToolResult = {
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
]);

const confirmSchema = z.object({ confirm: z.boolean().describe('Write these changes to the Rekordbox library') });

type Confirmation = 'yes' | 'no' | 'unsupported' | { pending: ToolResult };

/**
 * Asks the user to confirm through MCP elicitation when the client supports
 * it: multi-round-trip on the 2026-07-28 protocol, a direct request on older
 * ones. Clients without elicitation fall back to their own tool approval
 * (these tools are marked destructive, so hosts ask before running them).
 */
export async function confirm(server: McpServer, ctx: unknown, message: string): Promise<Confirmation> {
  const req = (ctx as { mcpReq?: Record<string, unknown> } | undefined)?.mcpReq ?? {};
  const envelope = req.envelope as { clientCapabilities?: { elicitation?: unknown } } | undefined;
  try {
    if (envelope) {
      if (!envelope.clientCapabilities?.elicitation) return 'unsupported';
      const responses = req.inputResponses as Record<string, unknown> | undefined;
      if (responses && 'confirm' in responses) {
        return acceptedContent(responses, 'confirm', confirmSchema)?.confirm === true ? 'yes' : 'no';
      }
      const pending = inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message, requestedSchema: confirmSchema }) } });
      return { pending: pending as unknown as ToolResult };
    }
    const caps = (server.server as unknown as { getClientCapabilities?: () => { elicitation?: unknown } | undefined }).getClientCapabilities?.();
    if (!caps?.elicitation || typeof req.elicitInput !== 'function') return 'unsupported';
    const res = (await (req.elicitInput as (p: unknown) => Promise<{ action: string; content?: { confirm?: boolean } }>)({
      message,
      requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Write these changes to Rekordbox' } }, required: ['confirm'] },
    })) ?? { action: 'cancel' };
    return res.action === 'accept' && res.content?.confirm === true ? 'yes' : 'no';
  } catch {
    return 'unsupported';
  }
}

function planModel(plan: EditPlan) {
  return {
    planId: plan.id,
    summary: plan.summary,
    changes: plan.changes.map((c) => `${c.action}: ${c.target}${c.before !== undefined ? ` (was ${c.before})` : ''}${c.after !== undefined ? ` → ${c.after}` : ''}`),
    warnings: plan.warnings.length ? plan.warnings : undefined,
    rekordboxOpen: plan.rekordboxRunning,
    next: plan.changes.length
      ? `Nothing has been written yet. Show the user these changes; when they agree, call apply_library_edit with planId "${plan.id}".` +
        (plan.rekordboxRunning ? ' Rekordbox is open right now: the user must close it before applying.' : '')
      : 'Nothing to change.',
  };
}

export function registerEditTools(server: McpServer, deps: EditToolDeps, panelUri: string): void {
  const uiMeta = { ui: { resourceUri: panelUri } };
  const write = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
  const previewOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

  /** Runs a write tool; any failure comes back in plain English with a one-click fix for the panel. */
  async function guard(fn: () => Promise<ToolResult>, fixCtx: { planId?: string; editId?: string } = {}): Promise<ToolResult> {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof EditError)) deps.log?.(`edit tool error: ${(e as Error).stack ?? e}`);
      const problem = explainEditError(e, fixCtx);
      const text = problem.fix ? `${problem.title} ${problem.fix}` : problem.title;
      return { ...fail(text), structuredContent: { view: 'problem', problem } };
    }
  }

  const previewUi = (plan: EditPlan, title: string) => ({ view: 'changes', title, plan });

  // ------------------------------------------------------------- edit_library
  registerAppTool(
    server,
    'edit_library',
    {
      title: 'Preview library changes',
      description:
        'Stage changes to the Rekordbox library and show a preview of exactly what will change. Writes NOTHING: ' +
        'after the user agrees, call apply_library_edit with the returned planId. Changes: createPlaylist (or folder, optionally with tracks), ' +
        'renamePlaylist, deletePlaylist, movePlaylist, addTracks, removeTracks, reorderPlaylist, setRating, setColor, setComment, addMyTag, removeMyTag. ' +
        'Batch related changes into one call; use "ref" on a created folder and pass it as "parent" of later creates.',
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
}

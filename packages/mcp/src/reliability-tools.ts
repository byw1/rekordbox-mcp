/**
 * Reliability tools: check and repair the library files (interrupted writes,
 * damage, backups), a redacted diagnostics report for bug reports, and the
 * opt-in usage statistics switch.
 */
import { basename } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import {
  checkLibraryCopy,
  checkLibraryFiles,
  checkTotals,
  createDiagnosticsReport,
  EditError,
  LIBRARY_CHECKS,
  libraryCheckUrl,
  friendlyError,
  newIssueUrl,
  problemText,
  TELEMETRY_POLICY,
  type ErrorLog,
  type LibraryEditor,
  type RekordboxLibrary,
  type Telemetry,
} from '@rekordbox-companion/core';
import { confirm } from './edit-tools.js';

export interface ReliabilityToolDeps {
  getLibrary: () => Promise<RekordboxLibrary>;
  getEditor?: () => Promise<LibraryEditor>;
  log?: (msg: string) => void;
  telemetry?: Telemetry;
  errors?: ErrorLog;
  libraryPath?: string | null;
  version: string;
}

export const REPO = 'byw1/rekordbox-mcp';

type ToolResult = { content: Array<{ type: 'text'; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
const ok = (model: unknown): ToolResult => ({ content: [{ type: 'text', text: typeof model === 'string' ? model : JSON.stringify(model) }] });
const fail = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

export function registerReliabilityTools(server: McpServer, deps: ReliabilityToolDeps, panelUri: string): void {
  // ------------------------------------------------- share_library_check
  registerAppTool(
    server,
    'share_library_check',
    {
      title: 'Check my library and share the result',
      description:
        'Tests Rekordbox Companion on a temporary copy of the library (reading everything, plus one change and its undo; the real library is only read) and makes an anonymous report: versions, rounded counts and pass/fail, no names. ' +
        'Returns a link to a GitHub form with the report filled in, which helps grow the compatibility list. Nothing is sent until the user presses Submit there. ' +
        'Use when the user wants to share or contribute a compatibility result, or asks whether everything works with their Rekordbox version.',
      inputSchema: z.object({
        rekordboxVersion: z.string().regex(/^\d{1,2}(\.\d{1,3}){1,3}$/).optional().describe('Only if the user told you, e.g. "7.3.0" (Rekordbox → About); normally found automatically'),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: panelUri } },
    },
    async ({ rekordboxVersion }) => {
      try {
        const report = await checkLibraryCopy(await deps.getLibrary(), { companion: deps.version, rekordbox: rekordboxVersion });
        const url = libraryCheckUrl(REPO, report);
        const totals = checkTotals(report);
        const checks = Object.entries(report.checks).map(([id, status]) => ({ id, label: LIBRARY_CHECKS[id as keyof typeof LIBRARY_CHECKS], status }));
        const model = {
          ...totals,
          checks: checks.map((c) => `${c.status}: ${c.label}`),
          report,
          shareLink: url,
          next:
            (report.rekordbox ? '' : 'The Rekordbox version was not found: ask the user (Rekordbox → About) and call this again with rekordboxVersion before sharing. ') +
            'Tell the user the result in one line. To share it they press the button or open shareLink, look it over and press Submit on GitHub (needs a free GitHub account; the post is public and shows their username). Nothing has been sent.',
        };
        return { ...ok(model), structuredContent: { view: 'librarycheck', ...totals, checks, report, url } };
      } catch (e) {
        const p = friendlyError(e);
        return { ...fail(problemText(p)), structuredContent: { view: 'problem', problem: p } };
      }
    },
  );

  // ------------------------------------------------- create_diagnostics_report
  server.registerTool(
    'create_diagnostics_report',
    {
      title: 'Create a diagnostics report',
      description:
        'Saves a redacted diagnostics report (versions, OS, library size and database schema, setup and file checks, recent errors) to a file the user can attach to a bug report, ' +
        'and returns a link to open a new GitHub issue. Contains no track, artist, playlist or file names. Use when the user wants to report a problem or asks for support.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => {
      let library: RekordboxLibrary | null = null;
      let editor: LibraryEditor | null = null;
      try {
        library = await deps.getLibrary();
        editor = deps.getEditor ? await deps.getEditor() : null;
      } catch {
        // the report explains why the library isn't available
      }
      const r = await createDiagnosticsReport({
        app: { name: 'Rekordbox Companion', version: deps.version, component: 'Claude extension' },
        library,
        editor,
        libraryPath: deps.libraryPath,
        errors: deps.errors,
        telemetry: deps.telemetry,
      });
      return ok({
        file: r.file,
        newIssue: newIssueUrl(REPO, { version: deps.version, component: 'Claude extension' }),
        summary: r.markdown.split('\n').slice(2, 7).join('\n'),
        next: 'Tell the user where the file is, that it contains no track or playlist names, and that they can open the link and drag the file into the issue. Nothing is sent automatically.',
      });
    },
  );

  // ------------------------------------------------------------- usage_stats
  server.registerTool(
    'usage_stats',
    {
      title: 'Anonymous usage statistics',
      description:
        'Shows or changes the opt-in anonymous usage statistics (off by default). "status" explains exactly what is and is not collected and shows everything waiting to be sent. ' +
        'Only call "enable" or "disable" when the user explicitly asks to turn statistics on or off.',
      inputSchema: z.object({ action: z.enum(['status', 'enable', 'disable']).optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ action }) => {
      const t = deps.telemetry;
      if (!t) return ok({ enabled: false, message: 'Usage statistics are not available in this build.' });
      if (action === 'enable' || action === 'disable') {
        const st = await t.status();
        if (st.forcedBySetting) return ok({ enabled: st.enabled, message: 'This is controlled by the extension setting "Share anonymous usage statistics"; change it there.' });
        await t.setEnabled(action === 'enable');
      }
      const st = await t.status();
      return ok({
        enabled: st.enabled,
        whatItMeans: TELEMETRY_POLICY,
        sending: st.endpoint ? `Sent once a day to ${st.endpoint}` : 'There is no statistics server yet, so nothing leaves this computer even when this is on.',
        pendingFile: st.file,
        pending: await t.preview(),
      });
    },
  );

  if (!deps.getEditor) return;
  const getEditor = deps.getEditor;

  server.registerTool(
    'repair_library',
    {
      title: 'Check and repair library files',
      description:
        'Checks the Rekordbox library FILES (not track metadata; use library_health for that): interrupted changes, damage, Rekordbox WAL, links to missing tracks, backups. ' +
        'action "check" (default) only reads. "recover" finishes or reverts an interrupted change and removes leftover temp files. ' +
        '"list_backups" lists backups. "restore_backup" puts a backup back as the library (Rekordbox closed; the current files are backed up first) and needs the user to agree first. ' +
        'Use when Rekordbox or this extension reports the library as damaged, after a crash during a change, or when the user wants an older library back.',
      inputSchema: z.object({
        action: z.enum(['check', 'recover', 'list_backups', 'restore_backup']).optional(),
        backup: z.string().optional().describe('Backup name from list_backups (for restore_backup)'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ action, backup }, ctx) => {
      try {
        const editor = await getEditor();
        switch (action ?? 'check') {
          case 'check': {
            const r = await checkLibraryFiles(editor);
            const mark = { ok: '✓', warn: '!', fail: '✗' } as const;
            return ok({
              ok: r.ok,
              headline: r.headline,
              checks: r.checks.map((c) => `${mark[c.status]} ${c.label}: ${c.detail}${c.fix ? ` [fix: ${c.fix === 'recover_interrupted_write' ? 'action "recover"' : 'action "restore_backup"'}]` : ''}`),
              newestBackups: r.backups.slice(0, 5).map((b) => ({ name: b.name, createdAt: b.createdAt, reason: b.label })),
              rekordboxOpen: r.rekordboxRunning,
            });
          }
          case 'recover': {
            const r = await editor.recover();
            await (await deps.getLibrary()).refresh();
            return ok({ outcome: r.outcome, message: r.message, removedTempFiles: r.removedTempFiles.map((p) => basename(p)) });
          }
          case 'list_backups': {
            const list = await editor.listBackups();
            return ok({ folder: editor.backupsDir, backups: list.map((b) => ({ name: b.name, createdAt: b.createdAt, reason: b.label, editId: b.editId, sizeMb: Math.round(b.bytes / 1e5) / 10 })) });
          }
          case 'restore_backup': {
            if (!backup) return fail('Say which backup to restore (call repair_library with action "list_backups" first).');
            const answer = await confirm(server, ctx, `Replace your Rekordbox library with the backup "${backup}"? Your current library is backed up first, so this can be reverted.`);
            if (typeof answer === 'object') return answer.pending;
            if (answer === 'no') return ok({ restored: false, message: 'Cancelled. Nothing was changed.' });
            const r = await editor.restoreBackup(backup);
            await (await deps.getLibrary()).refresh().catch(() => false);
            return ok({ restored: true, backup: r.restored.name, safetyBackup: basename(r.safetyBackup), message: 'Restored. Open Rekordbox to check. The library as it was just now is kept as the safety backup.' });
          }
        }
      } catch (e) {
        if (e instanceof EditError) return fail(e.message);
        deps.log?.(`repair_library error: ${(e as Error).stack ?? e}`);
        return fail(`Something went wrong: ${(e as Error).message}. Nothing was changed.`);
      }
    },
  );
}

/**
 * Reliability tools: check and repair the library files (interrupted writes,
 * damage, backups).
 */
import { basename } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { checkLibraryFiles, EditError, type LibraryEditor, type RekordboxLibrary } from '@rekordbox-companion/core';
import { confirm } from './edit-tools.js';

export interface ReliabilityToolDeps {
  getLibrary: () => Promise<RekordboxLibrary>;
  getEditor: () => Promise<LibraryEditor>;
  log?: (msg: string) => void;
}

type ToolResult = { content: Array<{ type: 'text'; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
const ok = (model: unknown): ToolResult => ({ content: [{ type: 'text', text: typeof model === 'string' ? model : JSON.stringify(model) }] });
const fail = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

export function registerReliabilityTools(server: McpServer, deps: ReliabilityToolDeps): void {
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
        const editor = await deps.getEditor();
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

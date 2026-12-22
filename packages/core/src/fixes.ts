/**
 * One-click fixes. Every problem a DJ can hit gets a plain-English headline,
 * what to do, and (where a button can help) the tool the panel should call
 * when they press it: "Check again", "I closed Rekordbox, apply now",
 * "Choose another library".
 */
import { EditError } from './edits.js';
import { RekordboxRunningError, StalePlanError } from './editor.js';
import { READ_ONLY_FIX, READ_ONLY_MESSAGE, ReadOnlyError } from './readonly.js';
import { explainError, ISSUES_URL, type FixAction, type FriendlyProblem } from './problems.js';

const CHECK_AGAIN: FixAction = { label: 'Check again', tool: 'check_setup' };
const CHOOSE_LIBRARY: FixAction = { label: 'Choose another library', tool: 'switch_library' };
const TRY_AGAIN = (tool?: string, args?: Record<string, unknown>): FixAction | undefined => (tool ? { label: 'Try again', tool, args } : undefined);

/** Adds the button that fixes a library problem, when there is one. */
export function withFix(p: FriendlyProblem, retry?: { tool: string; args?: Record<string, unknown> }): FriendlyProblem {
  if (p.action) return p;
  let action: FixAction | undefined;
  switch (p.code) {
    case 'drive-not-connected':
      action = { label: "It's plugged in, check again", tool: 'check_setup' };
      break;
    case 'override-missing':
    case 'override-no-db':
    case 'library-moved':
    case 'not-a-library':
    case 'rekordbox-5':
      action = CHOOSE_LIBRARY;
      break;
    case 'never-opened':
      action = { label: "I've opened Rekordbox, check again", tool: 'check_setup' };
      break;
    case 'not-installed':
      action = { label: "It's installed, check again", tool: 'check_setup' };
      break;
    case 'permission-denied':
      action = { label: "I've allowed it, check again", tool: 'check_setup' };
      break;
    case 'busy-saving':
    case 'file-locked':
    case 'out-of-memory':
      action = TRY_AGAIN(retry?.tool, retry?.args) ?? CHECK_AGAIN;
      break;
    case 'library-damaged':
      action = { label: "I've opened Rekordbox, check again", tool: 'check_setup' };
      break;
    case 'cannot-unlock':
    case 'unexpected':
      action = { label: 'Make a report to send us', tool: 'create_diagnostics_report' };
      break;
    default:
      action = CHECK_AGAIN;
  }
  return { ...p, action };
}

/** Explains any error a tool hit, with a one-click fix. */
export function friendlyError(e: unknown, retry?: { tool: string; args?: Record<string, unknown> }): FriendlyProblem {
  return withFix(explainError(e), retry);
}

/** Explains a failed library write, with a one-click fix. */
export function explainEditError(e: unknown, ctx: { planId?: string; editId?: string } = {}): FriendlyProblem {
  if (e instanceof RekordboxRunningError) {
    const action: FixAction | undefined = ctx.planId
      ? { label: 'I closed Rekordbox, apply now', tool: 'apply_library_edit', args: { planId: ctx.planId } }
      : ctx.editId !== undefined
        ? { label: 'I closed Rekordbox, undo now', tool: 'undo_library_edit', args: ctx.editId ? { editId: ctx.editId } : {} }
        : undefined;
    return {
      code: 'rekordbox-open',
      title: 'Close Rekordbox to apply this.',
      fix: 'Rekordbox keeps the library open while it runs, so changes can only be written while it is closed. Quit Rekordbox, then press the button. Nothing has been changed yet.',
      action,
    };
  }
  if (e instanceof ReadOnlyError) return { code: 'read-only', title: READ_ONLY_MESSAGE, fix: READ_ONLY_FIX };
  if (e instanceof StalePlanError) {
    return {
      code: 'library-changed',
      title: 'Rekordbox saved the library after this preview.',
      fix: 'Ask Claude to make the change again so the preview matches your library. Nothing has been changed.',
    };
  }
  if (e instanceof EditError) {
    const msg = e.message;
    if (/No pending preview/i.test(msg)) {
      return { code: 'preview-expired', title: 'That preview has expired.', fix: 'Ask Claude to make the change again. Nothing has been changed.' };
    }
    if (/has changed in Rekordbox since/i.test(msg)) {
      return {
        code: 'undo-blocked',
        title: 'You changed the library in Rekordbox after that edit.',
        fix: 'Undoing now would also throw away what you did in Rekordbox since. Press the button only if that is fine. A safety backup is made first.',
        action: { label: 'Undo anyway', tool: 'undo_library_edit', args: { ...(ctx.editId ? { editId: ctx.editId } : {}), force: true } },
      };
    }
    if (/no edits to undo/i.test(msg)) return { code: 'nothing-to-undo', title: 'There is nothing to undo.', fix: '' };
    return { code: 'edit-refused', title: msg, fix: '' };
  }
  const p = explainError(e);
  if (p.code === 'unexpected') {
    return {
      code: 'unexpected',
      title: `Something went wrong and nothing was changed (${(e as Error)?.message ?? e}).`,
      fix: `Try again. If it keeps happening, please report it at ${ISSUES_URL}.`,
      action: { label: 'Make a report to send us', tool: 'create_diagnostics_report' },
    };
  }
  return withFix(p);
}

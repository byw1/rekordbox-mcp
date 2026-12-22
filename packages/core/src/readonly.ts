/**
 * The read-only switch. When it is on, nothing in this project can change a
 * Rekordbox library, its analysis files or a USB stick: LibraryEditor and the
 * USB export check it themselves, so it holds whatever tool or app calls them.
 *
 * Turn it on with "Read-only mode" in the Claude extension settings, or with
 * RBC_READ_ONLY=1 in the environment. Saved sets, exported files and other
 * things in Rekordbox Companion's own folders still work.
 */
import { EditError } from './edits.js';

export function readOnlyFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  return /^(1|true|yes|on)$/i.test((env.RBC_READ_ONLY ?? '').trim());
}

export const READ_ONLY_MESSAGE = 'Read-only mode is on, so your Rekordbox library and USB sticks can\'t be changed.';
export const READ_ONLY_FIX =
  'To allow changes, turn off "Read-only mode" in Claude under Settings → Extensions → Rekordbox Companion (or remove RBC_READ_ONLY where you set it), then restart the app.';

export class ReadOnlyError extends EditError {
  constructor() {
    super(`${READ_ONLY_MESSAGE} ${READ_ONLY_FIX}`);
    this.name = 'ReadOnlyError';
  }
}

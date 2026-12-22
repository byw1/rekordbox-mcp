/** Detects whether Rekordbox is running (writes are only safe while it is closed). */
import { execFile } from 'node:child_process';
import { platform } from 'node:os';

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

/**
 * True when a Rekordbox process is running. Matches the app itself
 * (`rekordbox`, `rekordbox.exe`) but not helpers like `rekordboxAgent`.
 */
export async function isRekordboxRunning(): Promise<boolean> {
  const os = platform();
  const out = os === 'win32' ? await run('tasklist', ['/FO', 'CSV', '/NH']) : await run('ps', ['-A', '-o', 'comm=']);
  return processListHasRekordbox(out, os);
}

/** Looks for the Rekordbox app in `tasklist /FO CSV /NH` (Windows) or `ps -A -o comm=` output. */
export function processListHasRekordbox(out: string, os: NodeJS.Platform): boolean {
  if (os === 'win32') return out.split(/\r?\n/).some((l) => /^"rekordbox\.exe"/i.test(l));
  // On Linux, Rekordbox can only run under Wine, where it shows up as "rekordbox.exe".
  return out.split('\n').some((l) => /(^|\/)rekordbox(\.exe)?$/i.test(l.trim()));
}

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
  if (platform() === 'win32') {
    const out = await run('tasklist', ['/FO', 'CSV', '/NH']);
    return out.split(/\r?\n/).some((l) => /^"rekordbox\.exe"/i.test(l));
  }
  const out = await run('ps', ['-A', '-o', 'comm=']);
  return out.split('\n').some((l) => /(^|\/)rekordbox$/i.test(l.trim()));
}

import { describe, expect, it } from 'vitest';
import { processListHasRekordbox } from '../src/process.js';

describe('Rekordbox process detection', () => {
  it('finds rekordbox.exe in Windows tasklist CSV output', () => {
    const out = [
      '"System Idle Process","0","Services","0","8 K"',
      '"rekordboxAgent.exe","5120","Console","1","40,112 K"',
      '"rekordbox.exe","7344","Console","1","912,004 K"',
    ].join('\r\n');
    expect(processListHasRekordbox(out, 'win32')).toBe(true);
    expect(processListHasRekordbox('"REKORDBOX.EXE","1","Console","1","1 K"', 'win32')).toBe(true);
  });

  it('ignores the background agent on Windows', () => {
    expect(processListHasRekordbox('"rekordboxAgent.exe","5120","Console","1","40,112 K"\r\n', 'win32')).toBe(false);
    expect(processListHasRekordbox('', 'win32')).toBe(false);
  });

  it('finds the app on macOS but not its helpers', () => {
    expect(processListHasRekordbox('/sbin/launchd\n/Applications/rekordbox 7/rekordbox.app/Contents/MacOS/rekordbox\n', 'darwin')).toBe(true);
    expect(processListHasRekordbox('/Applications/rekordbox 7/rekordboxAgent.app/Contents/MacOS/rekordboxAgent\n', 'darwin')).toBe(false);
  });
});

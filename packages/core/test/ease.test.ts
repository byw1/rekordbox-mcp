import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chooseLibrary,
  chosenLibrary,
  EditError,
  effectiveLibraryPath,
  explainEditError,
  findLibraries,
  friendlyError,
  readPrefs,
  RekordboxLibrary,
  RekordboxRunningError,
  StalePlanError,
  updatePrefs,
  withFix,
  type HostEnv,
} from '../src/index.js';

function fakeEnv(platform: NodeJS.Platform, paths: string[], files: Record<string, string> = {}): HostEnv {
  const all = new Set([...paths, ...Object.keys(files)]);
  return {
    platform,
    home: platform === 'win32' ? 'C:\\Users\\dj' : '/Users/dj',
    appData: 'C:\\Users\\dj\\AppData\\Roaming',
    programFiles: ['C:\\Program Files'],
    exists: (p) => all.has(p),
    list: (dir) => [...new Set([...all].filter((p) => p.startsWith(dir + '/')).map((p) => p.slice(dir.length + 1).split('/')[0]!))],
    read: (p) => files[p] ?? null,
  };
}

const macOptions = '/Users/dj/Library/Application Support/Pioneer/rekordboxAgent/storage/options.json';

describe.runIf(process.platform !== 'win32')('findLibraries', () => {
  it('finds the main library, a library on an external drive and a USB export', () => {
    const env = fakeEnv('darwin', [
      '/Users/dj/Library/Pioneer/rekordbox/master.db',
      '/Volumes/GIG SSD/rekordbox/master.db',
      '/Volumes/PIONEER32/PIONEER/rekordbox/export.pdb',
      '/Volumes/Photos/DCIM/x.jpg',
    ]);
    const libs = findLibraries({ env, dir: '/nowhere' });
    expect(libs.map((l) => [l.name, l.kind, l.browseOnly])).toEqual([
      ['This Mac', 'computer', false],
      ['GIG SSD', 'drive', false],
      ['USB: PIONEER32', 'usb', true],
    ]);
    expect(libs[2]!.path).toBe('/Volumes/PIONEER32');
  });

  it('names the library Rekordbox itself points at on a drive', () => {
    const env = fakeEnv('darwin', ['/Volumes/DJ/rekordbox/master.db'], { [macOptions]: JSON.stringify({ options: [['db-path', '/Volumes/DJ/rekordbox/master.db']] }) });
    const libs = findLibraries({ env, dir: '/nowhere' });
    expect(libs).toHaveLength(1);
    expect(libs[0]!.found).toBe('rekordbox-settings');
    expect(libs[0]!.kind).toBe('drive');
  });

  it('never throws and returns nothing on a bare machine', () => {
    expect(findLibraries({ env: fakeEnv('darwin', []), dir: '/nowhere' })).toEqual([]);
  });
});

describe('library choice and prefs', () => {
  it('remembers the picked library, falls back when it is gone, and resets to automatic', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-choice-'));
    const lib = join(dir, 'lib');
    mkdirSync(lib);
    writeFileSync(join(lib, 'master.db'), 'x');
    expect(chosenLibrary(dir)).toBeNull();
    await chooseLibrary(join(lib, 'master.db'), dir);
    expect(effectiveLibraryPath('/setting', dir)).toEqual({ path: join(lib, 'master.db'), chosen: true, chosenMissing: null });
    await chooseLibrary(join(dir, 'gone', 'master.db'), dir);
    expect(effectiveLibraryPath('/setting', dir)).toEqual({ path: '/setting', chosen: false, chosenMissing: join(dir, 'gone', 'master.db') });
    await chooseLibrary(null, dir);
    expect(chosenLibrary(dir)).toBeNull();
  });

  it('reads defaults and keeps only known values', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-prefs-'));
    expect(readPrefs(dir)).toEqual({ onboardedAt: null, theme: 'auto', shortReplies: false, onlineLookup: false });
    const p = await updatePrefs({ theme: 'booth', shortReplies: true }, dir);
    expect(p).toMatchObject({ theme: 'booth', shortReplies: true });
    writeFileSync(join(dir, 'prefs.json'), JSON.stringify({ theme: 'neon', shortReplies: 'yes', extra: 1 }));
    expect(readPrefs(dir)).toEqual({ onboardedAt: null, theme: 'auto', shortReplies: false, onlineLookup: false });
    writeFileSync(join(dir, 'prefs.json'), '{broken');
    expect(readPrefs(dir).theme).toBe('auto');
  });
});

describe('one-click fixes', () => {
  it('gives every library problem a button', () => {
    for (const code of ['drive-not-connected', 'override-missing', 'never-opened', 'permission-denied', 'busy-saving', 'cannot-unlock', 'whatever']) {
      const p = withFix({ code, title: 't', fix: 'f' });
      expect(p.action?.label, code).toBeTruthy();
      expect(p.action?.tool, code).toMatch(/^[a-z_]+$/);
    }
    expect(withFix({ code: 'override-missing', title: '', fix: '' }).action?.tool).toBe('switch_library');
    expect(withFix({ code: 'busy-saving', title: '', fix: '' }, { tool: 'search_tracks', args: { text: 'x' } }).action).toEqual({ label: 'Try again', tool: 'search_tracks', args: { text: 'x' } });
  });

  it('keeps an existing action', () => {
    const action = { label: 'Do it', tool: 'x' };
    expect(withFix({ code: 'busy-saving', title: '', fix: '', action }).action).toBe(action);
  });

  it('explains raw errors in plain English', () => {
    const p = friendlyError(Object.assign(new Error('nope'), { code: 'EACCES' }));
    expect(p.code).toBe('permission-denied');
    expect(p.action?.label).toMatch(/check again/i);
  });

  it('turns "Rekordbox is open" into "Close Rekordbox to apply" with a retry button', () => {
    const p = explainEditError(new RekordboxRunningError(), { planId: 'abc123' });
    expect(p.title).toBe('Close Rekordbox to apply this.');
    expect(p.action).toEqual({ label: 'I closed Rekordbox, apply now', tool: 'apply_library_edit', args: { planId: 'abc123' } });
    expect(explainEditError(new RekordboxRunningError(), { editId: '' }).action?.tool).toBe('undo_library_edit');
  });

  it('explains stale previews, blocked undos and unexpected failures', () => {
    expect(explainEditError(new StalePlanError()).code).toBe('library-changed');
    expect(explainEditError(new EditError('No pending preview "x". Preview the changes again.')).code).toBe('preview-expired');
    const undo = explainEditError(new EditError('The library has changed in Rekordbox since the last edit. Undoing now…'), { editId: 'e1' });
    expect(undo.action).toEqual({ label: 'Undo anyway', tool: 'undo_library_edit', args: { editId: 'e1', force: true } });
    const odd = explainEditError(new Error('kaboom'));
    expect(odd.title).toContain('nothing was changed');
    expect(odd.action?.tool).toBe('create_diagnostics_report');
  });
});

it('finds a track said as "title by artist"', async () => {
  const lib = await RekordboxLibrary.openFile(join(import.meta.dirname, 'fixtures', 'small', 'master.db'));
  expect(lib.findTrack('Fever Shine by Bicep')).toMatchObject({ title: 'Fever Shine', artist: 'Bicep' });
  expect(lib.findTrack('“Fever  Shine”  BY Bicep')).toMatchObject({ title: 'Fever Shine', artist: 'Bicep' });
  expect(lib.findTrack('by')?.id).toBe(lib.findTrack(' by ')?.id);
});

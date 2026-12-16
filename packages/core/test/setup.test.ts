import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DecryptError, diagnoseSetup, explainError, explainMissingLibrary, externalVolume, LibraryNotFoundError, RekordboxLibrary, reportText, type HostEnv } from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');

/** A fake computer: a set of paths that exist, plus file contents. */
function fakeEnv(platform: NodeJS.Platform, paths: string[], files: Record<string, string> = {}): HostEnv {
  const all = new Set([...paths, ...Object.keys(files)]);
  return {
    platform,
    home: platform === 'win32' ? 'C:\\Users\\dj' : '/Users/dj',
    appData: 'C:\\Users\\dj\\AppData\\Roaming',
    programFiles: ['C:\\Program Files'],
    exists: (p) => all.has(p),
    list: (dir) => [...all].filter((p) => p.startsWith(dir + (platform === 'win32' ? '\\' : '/'))).map((p) => p.slice(dir.length + 1).split(/[\\/]/)[0]!),
    read: (p) => files[p] ?? null,
  };
}

const macOptions = '/Users/dj/Library/Application Support/Pioneer/rekordboxAgent/storage/options.json';
const opts = (dbPath: string): string => JSON.stringify({ options: [['db-path', dbPath]] });

describe('explainMissingLibrary', () => {
  it.runIf(process.platform !== 'win32')('says to plug in the drive when Rekordbox keeps the library on an unplugged external drive (Mac)', () => {
    const p = explainMissingLibrary(null, fakeEnv('darwin', ['/Applications/rekordbox 7'], { [macOptions]: opts('/Volumes/DJ SSD/rekordbox/master.db') }));
    expect(p.code).toBe('drive-not-connected');
    expect(p.title).toContain('“DJ SSD”');
  });

  it('says to plug in the drive for a Windows drive letter', () => {
    const env = fakeEnv('win32', []);
    env.read = (p) => (p.endsWith('options.json') ? opts('E:\\rekordbox\\master.db') : null);
    const p = explainMissingLibrary(null, env);
    expect(p.code).toBe('drive-not-connected');
    expect(p.title).toContain('“E:”');
  });

  it.runIf(process.platform !== 'win32')('spots a Rekordbox 5 library', () => {
    expect(explainMissingLibrary(null, fakeEnv('darwin', ['/Users/dj/Library/Pioneer/rekordbox/datafile.edb'])).code).toBe('rekordbox-5');
  });

  it.runIf(process.platform !== 'win32')('tells the user to open Rekordbox once when it is installed but has no library', () => {
    const p = explainMissingLibrary(null, fakeEnv('darwin', ['/Applications/rekordbox 7.app']));
    expect(p.code).toBe('never-opened');
    expect(p.title).toMatch(/^Rekordbox 7 is installed/);
  });

  it('says Rekordbox is not installed when there is no trace of it', () => {
    expect(explainMissingLibrary(null, fakeEnv('darwin', [])).code).toBe('not-installed');
    expect(explainMissingLibrary(null, fakeEnv('win32', [])).code).toBe('not-installed');
  });

  it.runIf(process.platform !== 'win32')('explains a bad library location setting', () => {
    expect(explainMissingLibrary('/Users/dj/Nope', fakeEnv('darwin', [])).code).toBe('override-missing');
    expect(explainMissingLibrary('/Users/dj/Music', fakeEnv('darwin', ['/Users/dj/Music'])).code).toBe('override-no-db');
    expect(explainMissingLibrary('/Volumes/USB/rekordbox', fakeEnv('darwin', [])).code).toBe('drive-not-connected');
  });

  it('works out external volumes', () => {
    expect(externalVolume('/Volumes/DJ SSD/rekordbox/master.db', fakeEnv('darwin', []))).toEqual({ name: 'DJ SSD', root: '/Volumes/DJ SSD' });
    expect(externalVolume('/Users/dj/Library/Pioneer/rekordbox/master.db', fakeEnv('darwin', []))).toBeNull();
    expect(externalVolume('C:\\Users\\dj\\master.db', fakeEnv('win32', []))).toBeNull();
    expect(externalVolume('d:\\rb\\master.db', fakeEnv('win32', []))?.name).toBe('D:');
  });
});

describe('explainError', () => {
  it('maps low-level failures to plain language', () => {
    expect(explainError(new DecryptError('Could not unlock the Rekordbox library.')).code).toBe('cannot-unlock');
    expect(explainError(new DecryptError('Library page 9 failed its integrity check (file may be mid-write).')).code).toBe('busy-saving');
    expect(explainError(Object.assign(new Error('nope'), { code: 'EACCES' }), { platform: 'darwin' }).fix).toContain('Privacy & Security');
    expect(explainError(Object.assign(new Error('busy'), { code: 'EBUSY' })).code).toBe('file-locked');
    expect(explainError(new Error('weird')).code).toBe('unexpected');
  });

  it('keeps the specific reason a library was not found', async () => {
    const err = await RekordboxLibrary.open({ path: join(tmpdir(), 'definitely-not-here-rbc') }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LibraryNotFoundError);
    expect(explainError(err).code).toBe('override-missing');
  });
});

describe('diagnoseSetup', () => {
  it('reports a healthy library', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-setup-'));
    const r = await diagnoseSetup({ path: join(FIX, 'small'), companionDir: dir });
    expect(r.ok).toBe(true);
    expect(r.headline).toMatch(/^Library connected · [\d,]+ tracks$/);
    expect(r.checks.map((c) => c.id)).toEqual(expect.arrayContaining(['os', 'found', 'unlock', 'tracks', 'sets']));
    expect(r.checks.find((c) => c.id === 'unlock')!.status).toBe('ok');
    expect(reportText(r)).toContain('✓ Library found');
  });

  it('explains an unreadable file without throwing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-bad-'));
    mkdirSync(join(dir, 'lib'));
    writeFileSync(join(dir, 'lib', 'master.db'), 'not a database');
    const r = await diagnoseSetup({ path: join(dir, 'lib'), companionDir: join(dir, 'c') });
    expect(r.ok).toBe(false);
    expect(r.problem?.code).toBe('library-damaged');
    expect(r.checks.find((c) => c.id === 'unlock')!.status).toBe('fail');
  });
});

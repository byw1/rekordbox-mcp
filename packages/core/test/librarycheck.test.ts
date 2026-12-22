import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkLibraryCopy, checkTotals, libraryCheckUrl, parseLibraryCheck, RekordboxLibrary, rekordboxVersion, roundCount, type HostEnv } from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');
const ROOT = join(import.meta.dirname, '..', '..', '..');
const env = (o: Partial<HostEnv> = {}): HostEnv => ({ platform: 'darwin', home: '/Users/dj', appData: '', programFiles: [], exists: () => false, list: () => [], read: () => null, ...o });
const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith('rbc-check-')).length;

async function report(dir = 'small') {
  const work = mkdtempSync(join(tmpdir(), 'rbc-lc-'));
  const db = join(work, 'master.db');
  copyFileSync(join(FIX, dir, 'master.db'), db);
  if (existsSync(join(FIX, dir, 'master.db-wal'))) copyFileSync(join(FIX, dir, 'master.db-wal'), `${db}-wal`);
  const lib = await RekordboxLibrary.openFile(db, work);
  const before = readFileSync(db);
  const names = [...lib.allTracks().flatMap((t) => [t.title, t.artist, t.album]), ...lib.playlistList().map((p) => p.name)].filter((n) => n.length > 5);
  const r = await checkLibraryCopy(lib, { companion: '0.1.0', rekordbox: '7.3.0', env: env() });
  expect(readFileSync(db).equals(before)).toBe(true);
  expect(readdirSync(work).filter((n) => !n.startsWith('master.db'))).toEqual([]);
  lib.close();
  return { r, names };
}

afterEach(() => {
  delete process.env.RBC_READ_ONLY;
});

describe('shareable library check', () => {
  it('passes on real-format libraries, leaves the library alone and holds no names', async () => {
    const n = leftovers();
    for (const dir of ['small', 'golden/rb6-early', 'golden/rb7.3-wal']) {
      const { r, names } = await report(dir);
      expect([dir, checkTotals(r).failed, r.checks['write-undo']]).toEqual([dir, 0, 'ok']);
      const text = JSON.stringify(r);
      for (const name of names) expect(text).not.toContain(name);
      expect(text).not.toContain(tmpdir());
    }
    expect(leftovers()).toBe(n);
  });

  it('skips the write test in read-only mode', async () => {
    process.env.RBC_READ_ONLY = '1';
    const { r } = await report();
    expect(r.checks['write-apply']).toBe('skipped');
    expect(r.checks.tracks).toBe('ok');
  });

  it('rounds counts', () => {
    expect([0, 3, 14, 956, 12431, 99999].map(roundCount)).toEqual([0, 10, 14, 960, 12000, 100000]);
  });

  it('finds the Rekordbox version, and only when there is exactly one', () => {
    const plist = (v: string) => `<key>CFBundleShortVersionString</key>\n\t<string>${v}</string>`;
    const mac = (apps: Record<string, string>) => env({ list: (d) => (d === '/Applications' ? Object.keys(apps) : []), read: (p) => { const a = /^\/Applications\/([^/]+)\//.exec(p)?.[1]; return a && apps[a] ? plist(apps[a]!) : null; } });
    expect(rekordboxVersion(mac({ 'rekordbox 7': '7.3.0' }))).toBe('7.3.0');
    expect(rekordboxVersion(mac({ 'rekordbox 6': '6.8.5', 'rekordbox 7': '7.3.0' }))).toBeNull();
    expect(rekordboxVersion(env({ platform: 'win32', programFiles: ['C:\\PF'], list: (d) => (/rekordbox$/.test(d) ? ['rekordbox 7.0.5'] : []) }))).toBe('7.0.5');
    expect(rekordboxVersion(env())).toBeNull();
  });

  it('fits in a GitHub link, and the ingest script reads it back', async () => {
    const { r } = await report();
    const url = new URL(libraryCheckUrl('byw1/rekordbox-mcp', r));
    expect(url.href.length).toBeLessThan(6000);
    const dir = mkdtempSync(join(tmpdir(), 'rbc-ingest-'));
    const body = `### Report\n\n\`\`\`json\n${url.searchParams.get('report')}\n\`\`\`\n\n### Anything to add? (optional)\n\n<script>alert(1)</script>`;
    const run = (b: string, ...args: string[]) => execFileSync(process.execPath, [join(ROOT, 'scripts/ingest-library-check.mjs'), ...args], { env: { ...process.env, ISSUE_BODY: b, ISSUE_NUMBER: '123' }, stdio: 'pipe' });
    run(body, '--write', '--dir', dir, '--comment', join(dir, 'c.md'));
    const saved = JSON.parse(readFileSync(join(dir, 'issue-123.json'), 'utf8'));
    expect(saved).toMatchObject({ issue: 123, rekordbox: '7.3.0', os: 'macOS', failed: 0 });
    expect(readFileSync(join(dir, 'c.md'), 'utf8')).not.toContain('script');
    expect(() => run(body, '--write', '--dir', dir)).toThrow(); // only once per issue
    run('nothing here', '--comment', join(dir, 'c.md'));
    expect(readFileSync(join(dir, 'c.md'), 'utf8')).toContain("couldn't be read");
  });

  it('drops or refuses anything that is not on the list', async () => {
    const { r } = await report();
    const evil = { ...r, note: '@everyone', library: { ...r.library, name: 'x' }, schema: { ...r.schema, newTables: ['djmdNew', '`](http://evil)', 'MyTable'] }, checks: { ...r.checks, extra: 'x' } };
    const clean = parseLibraryCheck(evil);
    expect(clean.schema.newTables).toEqual(['djmdNew']);
    expect(JSON.stringify(clean)).not.toMatch(/everyone|evil|extra|"name"/);
    for (const bad of [null, [], { ...r, rekordbox: '7.3 | <b>' }, { ...r, os: 'BeOS' }, { ...r, at: 'today' }, { ...r, companion: '$(id)' }, { ...r, library: { ...r.library, tracks: '5' } }, { ...r, checks: { opens: 'maybe' } }, { ...r, checks: {} }]) {
      expect(() => parseLibraryCheck(bad)).toThrow(/Not a library check report/);
    }
  });
});

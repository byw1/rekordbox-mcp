import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertSafe, createDiagnosticsReport, durationBucket, ErrorLog, errorCategory, LibraryEditor, redact, RekordboxLibrary, Telemetry } from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');
const tmp = () => mkdtempSync(join(tmpdir(), 'rbc-tel-'));

describe('usage statistics', () => {
  it('records and sends nothing until the user opts in', async () => {
    const dir = tmp();
    const sent: string[] = [];
    const t = new Telemetry({ dir, app: 'test', version: '1.0.0', send: async (_u, b) => (sent.push(b), true) });
    await t.record('search_tracks', true, 12);
    expect(existsSync(t.outboxFile)).toBe(false);
    expect(await t.preview()).toBeNull();
    expect(await t.flush('https://example.invalid/stats')).toBe(0);
    expect(sent).toEqual([]);
    expect((await t.status()).enabled).toBe(false);
  });

  it('aggregates counts per day with no free text', async () => {
    const dir = tmp();
    let now = new Date('2026-12-01T10:00:00Z');
    const sent: string[] = [];
    const t = new Telemetry({ dir, app: 'test', version: '1.0.0', now: () => now, send: async (_u, b) => (sent.push(b), true) });
    await t.setEnabled(true);
    t.setContext({ rekordboxDbVersion: '7000', tracks: 12_345 });
    await t.record('search_tracks', true, 12);
    await t.record('search_tracks', true, 400);
    await t.record('apply_library_edit', false, 30, 'Rekordbox is open. Close Rekordbox ... "Peak Time"');
    const p = (await t.preview())!;
    expect(p.installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(p.days).toHaveLength(1);
    expect(p.days[0]).toMatchObject({ day: '2026-12-01', rekordboxDb: '7000', librarySize: '5k-20k' });
    expect(p.days[0]!.tools.search_tracks).toEqual({ ok: 2, error: 0, durations: { '<50ms': 1, '<1s': 1 }, errors: {} });
    expect(p.days[0]!.tools.apply_library_edit!.errors).toEqual({ 'rekordbox-open': 1 });
    expect(JSON.stringify(p)).not.toContain('Peak');

    // Today's partial day is held back; finished days are sent and cleared.
    expect(await t.flush('https://example.invalid/stats')).toBe(0);
    now = new Date('2026-12-02T09:00:00Z');
    expect(await t.flush('https://example.invalid/stats')).toBe(1);
    expect(JSON.parse(sent[0]!).days[0].day).toBe('2026-12-01');
    expect((await t.preview())!.days).toEqual([]);
    // No endpoint configured: nothing leaves the computer.
    await t.record('x', true, 1);
    now = new Date('2026-12-03T09:00:00Z');
    expect(await t.flush(null)).toBe(0);
  });

  it('opting out deletes the id and everything pending', async () => {
    const t = new Telemetry({ dir: tmp(), app: 'test', version: '1.0.0' });
    await t.setEnabled(true);
    await t.record('search_tracks', true, 1);
    await t.setEnabled(false);
    expect(existsSync(t.outboxFile)).toBe(false);
    expect((await t.load()).installId).toBeNull();
    expect(await new Telemetry({ dir: tmp(), app: 'a', version: '1', forced: false }).enabled()).toBe(false);
  });

  it('refuses free text values', () => {
    expect(() => assertSafe('search_tracks')).not.toThrow();
    expect(() => assertSafe('/Users/dj/Music/a.mp3')).toThrow();
    expect(() => assertSafe('Bicep – Glue (Original Mix) feat. Someone Long Name')).toThrow();
    expect(durationBucket(10)).toBe('<50ms');
    expect(errorCategory('Couldn\'t find a Rekordbox library')).toBe('library-not-found');
  });
});

describe('diagnostics report', () => {
  it('redacts home folder, user name, quoted names, file names and emails', () => {
    const id = { home: '/Users/djsam', user: 'djsam' };
    const s = redact('Could not read /Users/djsam/Music/Peak Time/01 Glue.mp3 for "Friday Set" (djsam, sam@example.com)', id);
    expect(s).toBe('Could not read ~/Music/Peak Time/<file>.mp3 for "…" (<user>, <email>)');
    expect(redact('C:\\Users\\djsam\\Music\\a b.flac', { home: 'C:\\Users\\djsam', user: 'djsam' })).toBe('~\\Music\\<file>.flac');
  });

  it('describes the library without any track, artist or playlist names', async () => {
    const dir = tmp();
    const lib = await RekordboxLibrary.openFile(join(FIX, 'golden', 'rb7.0', 'master.db'));
    const editor = new LibraryEditor(lib.location, { dir: join(dir, 'companion'), isRunning: async () => false });
    const errors = new ErrorLog(join(dir, 'errors.json'));
    await errors.add('get_playlist', 'No playlist "Bangers 🔥" in /Users/someone/Music');
    const r = await createDiagnosticsReport({ app: { name: 'Rekordbox Companion', version: '0.1.0', component: 'test' }, library: lib, editor, errors, outDir: dir });
    expect(readFileSync(r.file, 'utf8')).toBe(r.markdown);
    const text = r.markdown;
    expect(text).toContain('"rekordboxDbVersion": "7000"');
    expect(text).toContain('djmdContent'); // schema is included
    expect(text).toContain('FutureColumn7');
    for (const t of lib.allTracks()) {
      if (t.title.length > 3) expect(text).not.toContain(t.title);
      if (t.artist.length > 3) expect(text).not.toContain(t.artist);
    }
    for (const p of lib.playlistList()) if (p.name.length > 3 && !/^(Gigs|Empty)$/.test(p.name)) expect(text).not.toContain(p.name);
    expect(text).not.toContain('Bangers');
    expect(text).not.toContain(lib.location.dbPath);
    lib.close();
  });
});

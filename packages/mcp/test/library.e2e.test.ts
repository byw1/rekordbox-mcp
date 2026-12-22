/**
 * End-to-end for the repair, enrich and convert tools: the built extension
 * over stdio, a temporary library and home folder, and no network.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVER = join(ROOT, 'packages', 'mcp', 'dist', 'bundle', 'server', 'index.mjs');
const FIX = join(ROOT, 'packages', 'core', 'test', 'fixtures');

type Res = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

describe.skipIf(!existsSync(SERVER))('repair, enrich and convert tools over stdio', () => {
  let client: Client;
  const home = mkdtempSync(join(tmpdir(), 'rbc-home-'));
  const lib = join(home, 'lib');
  const db = join(lib, 'master.db');
  const out = join(home, 'Music', 'Rekordbox Companion');

  beforeAll(async () => {
    mkdirSync(lib, { recursive: true });
    copyFileSync(join(FIX, 'small', 'master.db'), db);
    const anlz = join(lib, 'share', 'PIONEER', 'USBANLZ', '001', 'x');
    mkdirSync(anlz, { recursive: true });
    for (const f of ['ANLZ0000.DAT', 'ANLZ0000.EXT']) copyFileSync(join(FIX, 'anlz', f), join(anlz, f));
    client = new Client({ name: 'e2e-library', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [SERVER],
        env: { ...process.env, RBC_LIBRARY_PATH: lib, HOME: home, USERPROFILE: home, APPDATA: home, XDG_DATA_HOME: join(home, 'data'), RBC_NO_UPDATE_CHECK: '1' } as Record<string, string>,
        stderr: 'pipe',
      }),
    );
  });

  afterAll(async () => {
    await client?.close();
  });

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Res> => (await client.callTool({ name, arguments: args })) as unknown as Res;
  const json = (r: Res): any => JSON.parse(r.content[0]!.text!); // eslint-disable-line @typescript-eslint/no-explicit-any
  const applyAndUndo = async (planId: string, check: () => Promise<void>): Promise<void> => {
    const before = readFileSync(db);
    expect((await call('apply_library_edit', { planId })).isError).toBeFalsy();
    await check();
    expect((await call('undo_library_edit')).isError).toBeFalsy();
    expect(readFileSync(db).equals(before)).toBe(true);
  };

  it('finds a moved file, asks about uncertain ones and relinks what the user confirms', async () => {
    const moved = join(home, 'Music', 'Moved', '00001.mp3');
    mkdirSync(dirname(moved), { recursive: true });
    writeFileSync(moved, 'audio');
    const r = json(await call('rescue_missing_files', { trackIds: ['1', '2'], folders: [dirname(moved)] }));
    expect(r).toMatchObject({ checked: 2, missing: 2, notFoundTotal: 1 });
    expect(r.maybe[0]).toMatchObject({ trackId: '1', path: moved });
    const bad = json(await call('rescue_missing_files', { relink: [{ trackId: '1', path: join(home, 'nope.mp3') }] }));
    expect(bad.refused[0]).toMatch(/no file/);
    const prev = await call('rescue_missing_files', { relink: [{ trackId: '1', path: moved }] });
    expect(prev.structuredContent?.view).toBe('changes');
    await applyAndUndo(json(prev).planId, async () => {
      expect(json(await call('rescue_missing_files', { trackIds: ['1'] })).missing).toBe(0);
    });
  });

  it('suggests cues and says what it needs', async () => {
    const kept = json(await call('suggest_cues', { track: '1' }));
    expect(kept.alreadyHaveCues).toBe(1);
    const more = json(await call('suggest_cues', { track: '1', addToExisting: true }));
    expect(more.tracks).toBe(1);
    expect(json(await call('suggest_cues', { trackIds: ['50', '51'] })).suggested).toBe(0);
    expect((await call('suggest_cues')).isError).toBe(true);
  });

  it('keeps tag lookup off until the user agrees', async () => {
    const r = json(await call('look_up_tags', { trackIds: ['1'] }));
    expect(r.off).toBe(true);
    expect(r.message).toContain('go to musicbrainz.org');
    expect(json(await call('companion_settings')).onlineLookup).toBe(false);
    expect(json(await call('companion_settings', { onlineLookup: true })).onlineLookup).toBe(true);
    // Nothing to ask about: no request is made.
    expect(json(await call('look_up_tags', { trackIds: ['no-such-track'] }))).toMatchObject({ missingTags: 0, next: 'Nothing to fill in.' });
    await call('companion_settings', { onlineLookup: false });
  });

  it('exports to Traktor, finds that library again and imports it', async () => {
    const ex = json(await call('export_dj_library', { app: 'traktor' }));
    expect(ex.done).toBe(true);
    expect(ex.nextSteps).toMatch(/Traktor/);
    const ni = join(home, 'Documents', 'Native Instruments', 'Traktor 4.1.0');
    mkdirSync(ni, { recursive: true });
    copyFileSync(ex.files[0], join(ni, 'collection.nml'));
    expect(json(await call('import_dj_library')).found).toMatchObject([{ app: 'traktor' }]);
    const prev = json(await call('import_dj_library', { app: 'traktor', folderName: 'From Traktor' }));
    expect(prev.matched).toBe(ex.tracks);
    expect(prev.changes.length).toBeLessThanOrEqual(60);
    await applyAndUndo(prev.planId, async () => {
      const tree = JSON.parse((await client.readResource({ uri: 'rekordbox://playlists' })).contents[0]!.text as string);
      expect(tree.some((p: { name: string }) => p.name === 'From Traktor')).toBe(true);
    });
  });

  it('plans Serato crates first and writes them only when confirmed', async () => {
    const crates = join(home, 'Music', '_Serato_', 'Subcrates');
    const plan = json(await call('export_dj_library', { app: 'serato' }));
    expect(plan.crates).toBeGreaterThan(0);
    expect(existsSync(crates)).toBe(false);
    expect(json(await call('export_dj_library', { app: 'serato', confirm: true })).done).toBe(true);
    expect(readdirSync(crates)).toHaveLength(plan.crates);
    const back = json(await call('import_dj_library', { app: 'serato' }));
    expect(back.playlists).toBe(plan.crates);
    expect(json(await call('export_dj_library', { app: 'engine' })).files[0]).toContain(out);
    expect((await call('import_dj_library', { app: 'engine' })).content[0]!.text).toMatch(/No Engine DJ library found/);
  });
});

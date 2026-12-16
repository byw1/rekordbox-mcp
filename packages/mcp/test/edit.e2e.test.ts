/**
 * End-to-end for the write tools: runs the built extension over stdio against
 * a temporary copy of the encrypted test library.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVER = join(ROOT, 'packages', 'mcp', 'dist', 'bundle', 'server', 'index.mjs');
const FIX = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'small', 'master.db');

type Res = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

describe.skipIf(!existsSync(SERVER))('write tools over stdio', () => {
  let client: Client;
  const home = mkdtempSync(join(tmpdir(), 'rbc-home-'));
  const lib = join(home, 'lib');
  const music = join(home, 'Music');

  beforeAll(async () => {
    mkdirSync(lib, { recursive: true });
    copyFileSync(FIX, join(lib, 'master.db'));
    client = new Client({ name: 'e2e-edit', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { ...process.env, RBC_LIBRARY_PATH: lib, HOME: home, USERPROFILE: home, APPDATA: home, XDG_DATA_HOME: join(home, 'data'), RBC_NO_UPDATE_CHECK: '1' } as Record<string, string>,
      stderr: 'pipe',
    });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
  });

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Res> => (await client.callTool({ name, arguments: args })) as unknown as Res;
  const json = (r: Res): any => JSON.parse(r.content[0]!.text!); // eslint-disable-line @typescript-eslint/no-explicit-any

  it('offers the write tools with honest hints', async () => {
    const { tools } = await client.listTools();
    const t = (n: string) => tools.find((x) => x.name === n)!;
    expect(t('edit_library').annotations?.readOnlyHint).toBe(true);
    expect(t('apply_library_edit').annotations?.destructiveHint).toBe(true);
    expect(t('undo_library_edit').annotations?.destructiveHint).toBe(true);
    expect(t('export_rekordbox_xml')).toBeTruthy();
    expect(t('import_rekordbox_xml')).toBeTruthy();
  });

  it('previews, applies and undoes a change set', async () => {
    const before = readFileSync(join(lib, 'master.db'));
    const prev = await call('edit_library', {
      changes: [
        { op: 'createPlaylist', name: 'Claude Picks', trackIds: ['1', '2'] },
        { op: 'setComment', trackIds: ['2'], comment: 'from Claude' },
      ],
    });
    expect(prev.isError).toBeFalsy();
    expect(prev.structuredContent?.view).toBe('changes');
    const plan = json(prev);
    expect(plan.changes.length).toBe(3);
    expect(readFileSync(join(lib, 'master.db')).equals(before)).toBe(true);

    const applied = await call('apply_library_edit', { planId: plan.planId });
    expect(applied.isError).toBeFalsy();
    expect(json(applied).applied).toBe(true);
    const pl = json(await call('get_playlist', { playlist: 'Claude Picks' }));
    expect(pl.tracks.map((t: { id: string }) => t.id)).toEqual(['1', '2']);

    const hist = json(await call('edit_history'));
    expect(hist.edits[0]).toMatchObject({ undone: false });
    const undo = await call('undo_library_edit');
    expect(undo.isError).toBeFalsy();
    expect(readFileSync(join(lib, 'master.db')).equals(before)).toBe(true);
    expect((await call('get_playlist', { playlist: 'Claude Picks' })).isError).toBe(true);
  });

  it('bulk retags by plain-English query and suggests genre spelling fixes', async () => {
    const fixes = json(await call('retag_tracks', { suggestGenreFixes: true }));
    expect(fixes).toHaveProperty('variants');
    const prev = await call('retag_tracks', { query: 'garage', set: { genre: 'UK Garage', addMyTag: 'Retagged' } });
    expect(prev.isError).toBeFalsy();
    const plan = json(prev);
    expect(plan.selected.tracks).toBeGreaterThan(0);
    expect(plan.changes.some((c: string) => c.startsWith('genre:'))).toBe(true);
    expect((await call('apply_library_edit', { planId: plan.planId })).isError).toBeFalsy();
    const found = json(await call('find_tracks', { query: 'UK Garage' }));
    expect(found.total).toBe(plan.selected.tracks);
    await call('undo_library_edit');
  });

  it('edits cues and files playlists into folder paths', async () => {
    const prev = await call('edit_cues', { track: '1', set: [{ slot: 'B', at: { ms: 45000 }, loopBeats: 8, comment: 'Build' }], remove: [{ slot: 'D' }] });
    expect(prev.isError).toBeFalsy();
    const plan = json(prev);
    expect(plan.changes.join(' ')).toMatch(/hot cue B at 0:45.0 \(loop to 0:48.9\)/);
    expect((await call('apply_library_edit', { planId: plan.planId })).isError).toBeFalsy();
    const t = json(await call('get_track', { track: '1' }));
    expect(JSON.stringify(t)).toContain('Build');

    const folders = json(await call('edit_library', { changes: [{ op: 'ensureFolder', path: 'Gigs/2026' }, { op: 'createPlaylist', name: 'NYE', parent: 'Gigs/2026', trackIds: ['3'] }] }));
    expect((await call('apply_library_edit', { planId: folders.planId })).isError).toBeFalsy();
    const tree = JSON.parse((await client.readResource({ uri: 'rekordbox://playlists' })).contents[0]!.text as string);
    const gigs = tree.find((p: { name: string }) => p.name === 'Gigs');
    expect(gigs.children.find((c: { name: string }) => c.name === '2026').children[0].name).toBe('NYE');
    const pl = await call('get_playlist', { playlist: 'Friday Warmup' });
    expect(pl.structuredContent).toMatchObject({ reorderable: true });
  });

  it('explains bad edits without changing anything', async () => {
    const r = await call('edit_library', { changes: [{ op: 'addTracks', playlist: 'No Such Playlist', trackIds: ['1'] }] });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/No playlist matches/);
    expect((await call('apply_library_edit', { planId: 'nope' })).isError).toBe(true);
  });

  it('exports Rekordbox XML and imports it back as a new folder', async () => {
    const ex = json(await call('export_rekordbox_xml', { playlists: ['Friday Warmup'], fileName: 'warmup' }));
    expect(ex.file).toBe(join(music, 'Rekordbox Companion', 'warmup.xml'));
    expect(ex.playlists).toBe(1);
    const xml = readFileSync(ex.file, 'utf8');
    expect(xml).toContain('<DJ_PLAYLISTS Version="1.0.0">');
    const copy = join(home, 'copy.xml');
    writeFileSync(copy, xml);
    const imp = await call('import_rekordbox_xml', { path: copy, folderName: 'Restored' });
    expect(imp.isError).toBeFalsy();
    const j = json(imp);
    expect(j.matchedTracks).toBe(4);
    expect(j.notInLibrary).toBe(0);
    await call('apply_library_edit', { planId: j.planId });
    const tree = json(await call('list_playlists'));
    const restored = tree.find((p: { name: string }) => p.name === 'Restored');
    expect(restored.children.map((c: { name: string }) => c.name)).toEqual(['Friday Warmup']);
  });

  it('checks library files and lists backups', async () => {
    const r = json(await call('repair_library'));
    expect(r.ok).toBe(true);
    expect(r.checks.join('\n')).toMatch(/Interrupted change: None/);
    const b = json(await call('repair_library', { action: 'list_backups' }));
    expect(b.backups.length).toBeGreaterThan(0);
    expect(json(await call('repair_library', { action: 'recover' })).outcome).toBe('clean');
  });

  it('creates a redacted diagnostics report', async () => {
    const r = json(await call('create_diagnostics_report'));
    expect(existsSync(r.file)).toBe(true);
    const text = readFileSync(r.file, 'utf8');
    expect(text).toContain('Rekordbox Companion diagnostics');
    expect(text).not.toContain('Glue');
    expect(r.newIssue).toMatch(/^https:\/\/github\.com\/byw1\/rekordbox-mcp\/issues\/new\?/);
  });

  it('keeps usage statistics off until asked, and shows what they contain', async () => {
    let r = json(await call('usage_stats'));
    expect(r.enabled).toBe(false);
    expect(r.pending).toBeNull();
    expect(r.whatItMeans.join(' ')).toMatch(/Never collected/);
    r = json(await call('usage_stats', { action: 'enable' }));
    expect(r.enabled).toBe(true);
    await call('library_overview');
    r = json(await call('usage_stats'));
    expect(r.pending.days[0].tools.library_overview.ok).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(r.pending)).not.toMatch(/Glue|Bicep/);
    r = json(await call('usage_stats', { action: 'disable' }));
    expect(r.enabled).toBe(false);
    expect(r.pending).toBeNull();
  });
});

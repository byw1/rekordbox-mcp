/**
 * End-to-end for the ease-of-use tools: welcome tour, library switching,
 * booth/short-reply settings, undo timeline and one-click fixes, against the
 * built server and copies of the encrypted test library.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVER = join(ROOT, 'packages', 'mcp', 'dist', 'bundle', 'server', 'index.mjs');
const FIX = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'small', 'master.db');

type Res = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, any>; isError?: boolean }; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.skipIf(!existsSync(SERVER))('ease-of-use tools over stdio', () => {
  let client: Client;
  const home = mkdtempSync(join(tmpdir(), 'rbc-ease-'));
  const libA = join(home, 'libA');
  const libB = join(home, 'Gig Drive');

  beforeAll(async () => {
    for (const d of [libA, libB]) {
      mkdirSync(d, { recursive: true });
      copyFileSync(FIX, join(d, 'master.db'));
    }
    client = new Client({ name: 'e2e-ease', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { ...process.env, RBC_LIBRARY_PATH: libA, HOME: home, USERPROFILE: home, APPDATA: home, XDG_DATA_HOME: join(home, 'data'), RBC_NO_UPDATE_CHECK: '1' } as Record<string, string>,
      stderr: 'pipe',
    });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
  });

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Res> => (await client.callTool({ name, arguments: args })) as unknown as Res;

  it('offers the tools and prompts with the panel attached', async () => {
    const { tools } = await client.listTools();
    for (const name of ['welcome', 'switch_library', 'companion_settings', 'edit_history']) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeTruthy();
      expect((tool!._meta as any)?.ui?.resourceUri).toBe('ui://rekordbox-companion/panel.html'); // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(expect.arrayContaining(['get-started', 'booth-mode']));
  });

  it('welcome finds the library and offers a tour, then remembers it is done', async () => {
    const r = await call('welcome');
    expect(r.isError).toBeFalsy();
    const sc = r.structuredContent!;
    expect(sc.view).toBe('welcome');
    expect(sc.step).toBe('tour');
    expect(sc.stats.tracks).toBe(399);
    expect(sc.tour.length).toBeGreaterThanOrEqual(4);
    expect(sc.prefs.onboardedAt).toBeNull();
    const done = await call('welcome', { done: true });
    expect(done.structuredContent!.step).toBe('done');
    expect(done.structuredContent!.prefs.onboardedAt).toMatch(/^\d{4}-/);
  });

  it('switches to another library and back to automatic', async () => {
    const list = await call('switch_library');
    expect(list.structuredContent!.view).toBe('libraries');
    expect(list.structuredContent!.libraries.find((l: any) => l.active).path).toBe(join(libA, 'master.db')); // eslint-disable-line @typescript-eslint/no-explicit-any

    const sw = await call('switch_library', { use: libB });
    expect(sw.isError).toBeFalsy();
    expect(sw.structuredContent!.note).toBe('Now using Gig Drive.');
    expect(sw.structuredContent!.libraries.find((l: any) => l.active).path).toBe(join(libB, 'master.db')); // eslint-disable-line @typescript-eslint/no-explicit-any
    const stats = JSON.parse((await call('library_overview')).content[0]!.text!);
    expect(stats.dbPath).toBe(join(libB, 'master.db'));

    const back = await call('switch_library', { use: 'auto' });
    expect(back.structuredContent!.libraries.find((l: any) => l.active).path).toBe(join(libA, 'master.db')); // eslint-disable-line @typescript-eslint/no-explicit-any
  });

  it('explains an unknown library with a one-click way out', async () => {
    const r = await call('switch_library', { use: 'No Such Drive' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent!.view).toBe('problem');
    expect(r.structuredContent!.problem.action).toEqual({ label: 'Show libraries', tool: 'switch_library' });
  });

  it('short replies lead with one line to say, and booth mode is remembered', async () => {
    const s = await call('companion_settings', { theme: 'booth', shortReplies: true });
    expect(s.structuredContent!.prefs).toMatchObject({ theme: 'booth', shortReplies: true });
    const r = await call('search_tracks', { limit: 20 });
    const text = r.content[0]!.text!;
    expect(text.split('\n')[0]).toMatch(/^Say: .+ by .+\(.+\)/);
    expect(text).toContain('Short replies are ON');
    expect(JSON.parse(text.split('\n').slice(2).join('\n')).tracks).toHaveLength(5);
    expect((r.structuredContent!.tracks as unknown[]).length).toBe(20); // the panel still gets everything
    await call('companion_settings', { shortReplies: false });
    expect((await call('search_tracks', { limit: 3 })).content[0]!.text!.startsWith('{')).toBe(true);
    expect((await call('companion_settings')).structuredContent!.prefs.theme).toBe('booth');
  });

  it('shows the undo timeline and explains an expired preview with a fix', async () => {
    const h = await call('edit_history');
    expect(h.isError).toBeFalsy();
    expect(h.structuredContent).toMatchObject({ view: 'history', edits: [] });
    const r = await call('apply_library_edit', { planId: 'nope' });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/No pending preview|expired/);
  });
});

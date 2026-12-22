/**
 * Community plugins end to end: the built extension over stdio, first with a
 * plugin that is only in the folder, then after the DJ turned it on.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVER = join(ROOT, 'packages', 'mcp', 'dist', 'bundle', 'server', 'index.mjs');

type Res = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, any>; isError?: boolean }; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.skipIf(!existsSync(SERVER))('community plugins over stdio', () => {
  const home = mkdtempSync(join(tmpdir(), 'rbc-home-'));
  const lib = join(home, 'lib');
  mkdirSync(lib);
  copyFileSync(join(ROOT, 'packages/core/test/fixtures/small/master.db'), join(lib, 'master.db'));
  const open: Client[] = [];

  async function start(answer?: boolean): Promise<Client> {
    const client = new Client({ name: 'e2e-plugins', version: '1.0.0' }, { capabilities: answer === undefined ? {} : { elicitation: {} } });
    if (answer !== undefined) client.setRequestHandler('elicitation/create', async () => ({ action: 'accept' as const, content: { confirm: answer } }));
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [SERVER],
        env: { ...process.env, RBC_LIBRARY_PATH: lib, HOME: home, USERPROFILE: home, APPDATA: home, XDG_DATA_HOME: join(home, 'data'), RBC_NO_UPDATE_CHECK: '1' } as Record<string, string>,
        stderr: 'pipe',
      }),
    );
    open.push(client);
    return client;
  }
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as unknown as Res;
  const json = (r: Res) => JSON.parse(r.content[0]!.text!);

  afterAll(async () => {
    for (const c of open) await c.close();
  });

  it('lists a plugin without running it, and asks before turning it on', async () => {
    const no = await start(false);
    const folder = json(await call(no, 'plugins')).pluginsFolder as string;
    cpSync(join(ROOT, 'examples/plugins/wedding-tools'), join(folder, 'wedding-tools'), { recursive: true });
    expect(json(await call(no, 'plugins')).plugins[0]).toMatchObject({ id: 'wedding-tools', status: 'off' });
    expect(json(await call(no, 'set_plugin', { id: 'wedding-tools', on: true }))).toMatchObject({ changed: false });
    expect(json(await call(no, 'plugins')).plugins[0].status).toBe('off');

    const yes = await start(true);
    expect(json(await call(yes, 'set_plugin', { id: 'wedding-tools', on: true }))).toMatchObject({ changed: true });
    expect(json(await call(yes, 'plugins')).plugins[0].status).toBe('on after Claude restarts');
    expect((await yes.listTools()).tools.some((t) => t.name.startsWith('wedding-tools'))).toBe(false);
  });

  it('adds its tools, crate, shape, prompt and export after a restart', async () => {
    const c = await start();
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['wedding-tools__clean_versions', 'wedding-tools__tag_first_dance', 'wedding-tools__export_running_order']));
    const { prompts } = await c.listPrompts();
    expect(prompts.map((p) => p.name)).toContain('wedding-tools--plan-wedding');

    const playlist = json(await call(c, 'list_playlists', { flat: true })).find((p: { kind: string; trackCount: number }) => p.kind === 'playlist' && p.trackCount > 1);
    const clean = json(await call(c, 'wedding-tools__clean_versions', { playlist: playlist.id }));
    expect(clean).toHaveLength(playlist.trackCount);

    const set = await call(c, 'build_set', { shape: 'wedding-tools--wedding-night', length: 4, maxTempoShiftPct: 16 });
    expect(set.isError).toBeFalsy();
    expect(set.structuredContent!.steps[0].target).toBe(3);

    const out = json(await call(c, 'wedding-tools__export_running_order', { playlist: playlist.id }));
    expect(out.saved.startsWith(home)).toBe(true);
    expect(readFileSync(out.saved, 'utf8')).toMatch(/^0:00 {2}1\. /m);
  });

  it('can only propose library changes', async () => {
    const c = await start();
    const before = readFileSync(join(lib, 'master.db'));
    const r = await call(c, 'wedding-tools__tag_first_dance', { trackIds: ['1', '2'] });
    expect(r.structuredContent!.view).toBe('changes');
    expect(json(r).next).toContain('Nothing has been written yet');
    expect(readFileSync(join(lib, 'master.db')).equals(before)).toBe(true);
    const applied = await call(c, 'apply_library_edit', { planId: json(r).planId });
    expect(json(applied).applied).toBe(true);
  });

  it('reports a plugin error as the plugin\'s', async () => {
    const c = await start();
    const r = await call(c, 'wedding-tools__tag_first_dance', { trackIds: ['no-such-track'] });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('Wedding DJ tools');
  });
});

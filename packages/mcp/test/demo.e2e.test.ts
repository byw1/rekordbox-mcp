/** Demo mode end to end: the built server on a computer with no Rekordbox library. */
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';

const SERVER = join(import.meta.dirname, '..', 'dist', 'bundle', 'server', 'index.mjs');

type Res = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, any>; isError?: boolean }; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.skipIf(!existsSync(SERVER))('demo mode over stdio', () => {
  let client: Client;
  afterEach(async () => {
    await client?.close();
  });

  async function start(extra: Record<string, string>) {
    const home = mkdtempSync(join(tmpdir(), 'rbc-demo-e2e-'));
    client = new Client({ name: 'e2e-demo', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [SERVER],
        env: { ...process.env, RBC_LIBRARY_PATH: '', HOME: home, USERPROFILE: home, APPDATA: home, XDG_DATA_HOME: join(home, 'data'), RBC_NO_UPDATE_CHECK: '1', ...extra } as Record<string, string>,
        stderr: 'pipe',
      }),
    );
    return async (name: string, args: Record<string, unknown> = {}): Promise<Res> => (await client.callTool({ name, arguments: args })) as unknown as Res;
  }

  it('RBC_DEMO=1 answers from the demo library, and changes can be applied and undone', async () => {
    const call = await start({ RBC_DEMO: '1' });
    const o = JSON.parse((await call('library_overview')).content[0]!.text!);
    expect(o.tracks).toBe(401);
    expect(o.demo).toMatch(/made-up/);
    const saved = await call('build_set', { name: 'Demo set', length: 6, save: true });
    expect(JSON.parse(saved.content[0]!.text!).saved.playlistFile).toContain(join('demo', 'state', 'exports'));
    const plan = await call('edit_library', { changes: [{ op: 'createPlaylist', name: 'Try me', trackIds: ['1', '2'] }] });
    const applied = await call('apply_library_edit', { planId: plan.structuredContent!.plan.id });
    expect(applied.structuredContent!.view).toBe('applied');
    const undone = await call('undo_library_edit');
    expect(undone.structuredContent!.view).toBe('undone');
    const preview = await call('track_preview', { track: '1' });
    expect(preview.structuredContent!.note).toMatch(/made up/);
  });

  it('with no Rekordbox library, offers the demo and switches to it and back', async () => {
    const call = await start({});
    const lost = await call('library_overview');
    expect(lost.isError).toBe(true);
    const libs = await call('switch_library');
    expect(libs.structuredContent!.libraries.at(-1).kind).toBe('demo');
    const on = await call('switch_library', { use: 'demo' });
    expect(on.structuredContent!.libraries.find((l: any) => l.active).kind).toBe('demo'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((await call('welcome')).structuredContent!.demo).toBe(true);
    await call('switch_library', { use: 'auto' });
    expect((await call('library_overview')).isError).toBe(true);
  });
});

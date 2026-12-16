/**
 * End-to-end for the power tools (natural-language query, sound-alikes,
 * analysis checks, stems and loops, now playing) and the resources and
 * prompts, against the built server over stdio.
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVER = join(ROOT, 'packages', 'mcp', 'dist', 'bundle', 'server', 'index.mjs');
const LIB = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'small');

type Res = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

describe.skipIf(!existsSync(SERVER))('power tools over stdio', () => {
  let client: Client;
  const home = mkdtempSync(join(tmpdir(), 'rbc-home-'));

  beforeAll(async () => {
    client = new Client({ name: 'e2e-power', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { ...process.env, RBC_LIBRARY_PATH: LIB, HOME: home, USERPROFILE: home, APPDATA: home, RBC_NO_UPDATE_CHECK: '1' } as Record<string, string>,
      stderr: 'pipe',
    });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
  });

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Res> => (await client.callTool({ name, arguments: args })) as unknown as Res;
  const json = (r: Res): any => JSON.parse(r.content[0]!.text!); // eslint-disable-line @typescript-eslint/no-explicit-any

  it('lists the new tools as read-only', async () => {
    const { tools } = await client.listTools();
    for (const name of ['find_tracks', 'similar_tracks', 'check_analysis', 'stems_and_loops', 'now_playing']) {
      const t = tools.find((x) => x.name === name);
      expect(t, name).toBeTruthy();
      expect(t!.annotations?.readOnlyHint).toBe(true);
    }
  });

  it('find_tracks explains how it read the request', async () => {
    const r = json(await call('find_tracks', { query: 'techno 118-130, 3+ stars, never played out' }));
    expect(r.understood).toEqual(expect.arrayContaining(['118–130 BPM', 'rated 3★ or more', 'never played out at a gig']));
    expect(r.total).toBeGreaterThan(0);
    expect(r.tracks.every((t: { bpm: number; rating: number }) => t.rating >= 3)).toBe(true);
  });

  it('similar_tracks falls back to tags without analysis files', async () => {
    const r = json(await call('similar_tracks', { track: 'Bicep - Glue', limit: 5 }));
    expect(r.seed.title).toBe('Glue');
    expect(r.similar.length).toBe(5);
    expect(r.note).toMatch(/tags only/);
  });

  it('check_analysis reports issues with fixes', async () => {
    const r = json(await call('check_analysis', { limit: 5 }));
    expect(r.checked).toBeGreaterThan(300);
    expect(r.issues.length).toBeLessThanOrEqual(5);
    for (const i of r.issues) expect(i.fix).toBeTruthy();
  });

  it('stems_and_loops shows saved loops for a track', async () => {
    const r = json(await call('stems_and_loops', { track: '1' }));
    expect(r.loops).toEqual([expect.objectContaining({ slot: 'D', at: '1:02', length: '16 beats' })]);
    const lib = json(await call('stems_and_loops', {}));
    expect(lib).toHaveProperty('mashups');
  });

  it('now_playing answers from the play history', async () => {
    const r = json(await call('now_playing', {}));
    expect(r.track.title).toBeTruthy();
    expect(r.say).toMatch(/Last played|Now playing/);
  });

  it('serves resources and a track template', async () => {
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toEqual(expect.arrayContaining(['rekordbox://now-playing', 'rekordbox://library/overview', 'rekordbox://playlists', 'rekordbox://sets', 'rekordbox://history/last']));
    const tree = JSON.parse((await client.readResource({ uri: 'rekordbox://playlists' })).contents[0]!.text as string);
    expect(tree.map((p: { name: string }) => p.name)).toContain('Gigs');
    const track = JSON.parse((await client.readResource({ uri: 'rekordbox://track/1' })).contents[0]!.text as string);
    expect(track.title).toBe('Glue');
    expect(track.loops).toHaveLength(1);
  });

  it('offers guided prompts', async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(expect.arrayContaining(['prep-gig', 'live-copilot', 'fix-analysis', 'sounds-like', 'mashup-ideas', 'ask-library']));
    const p = await client.getPrompt({ name: 'prep-gig', arguments: { when: 'Friday', slot: 'peak time' } });
    expect((p.messages[0]!.content as { text: string }).text).toMatch(/Friday/);
  });
});

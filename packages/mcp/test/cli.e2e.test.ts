/** Runs the built `rekordbox-companion` command the way people and AI apps do. */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { describe, expect, it } from 'vitest';
import { SMALL_TOOLS } from '../src/tool-sets.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI = join(ROOT, 'packages', 'mcp', 'dist', 'bundle', 'server', 'cli.mjs');
const FIX = join(ROOT, 'packages', 'core', 'test', 'fixtures');
const LIB = join(FIX, 'small');
const home = mkdtempSync(join(tmpdir(), 'rbc-cli-'));
const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, XDG_DATA_HOME: '', RBC_LIBRARY_PATH: LIB, RBC_NO_UPDATE_CHECK: '1' } as Record<string, string>;

function run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    execFile(process.execPath, [CLI, ...args], { env }, (e, out, err) => done({ code: e ? Number(e.code) : 0, out, err }));
  });
}

async function connect(clientName: string, args: string[]): Promise<Client> {
  const client = new Client({ name: clientName, version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, ...args], env, stderr: 'ignore' }));
  return client;
}

describe.skipIf(!existsSync(CLI))('the rekordbox-companion command', () => {
  it('answers questions in plain text and as JSON', async () => {
    const [stats, search, json, track] = await Promise.all([run('stats'), run('search', 'glue', '--limit', '3'), run('call', 'search_tracks', '{"text":"Bicep - Glue"}'), run('track', 'Bicep - Glue')]);
    expect(stats.out).toMatch(/^Tracks\s+399 /);
    expect(search.out).toContain('Bicep - Glue');
    expect(JSON.parse(json.out).tracks[0].title).toBe('Glue');
    expect(JSON.parse((await run('stats', '--json')).out).tracks).toBe(399);
    expect(track.out).toMatch(/^Bicep - Glue\n/);
    expect([stats, search, json, track].every((r) => r.code === 0 && r.err === '')).toBe(true);
  });

  it('plans, mixes and lists', async () => {
    const [next, mix, set, playlist, check] = await Promise.all([run('next', 'Bicep - Glue'), run('mix', 'Bicep - Glue', 'Fever Shine by Bicep'), run('set', '--minutes', '30'), run('playlist', 'Friday Warmup'), run('check')]);
    expect(next.out).toContain('After Bicep - Glue');
    expect(mix.out).toMatch(/into Bicep – Fever Shine[^]*Start mixing at/);
    expect(set.out).toContain('opener');
    expect(playlist.out).toContain('4 tracks');
    expect(check.out).toMatch(/^Library connected/);
  });

  it('exits with 1 when the answer is no and 2 when the question is wrong', async () => {
    const [missing, badLibrary, unknown, badLimit, write] = await Promise.all([run('track', 'zzzzqqqq'), run('stats', '--library', join(home, 'nope')), run('dance'), run('search', 'x', '--limit', 'ten'), run('call', 'build_set')]);
    expect([missing.code, badLibrary.code, unknown.code, badLimit.code, write.code]).toEqual([1, 1, 2, 2, 2]);
    expect(badLibrary.err).toContain('no Rekordbox library at');
    expect(write.err).toContain('AI app');
  });

  it('opens a USB stick', async () => {
    const r = await run('search', '120-130', '--library', join(FIX, 'usb'));
    expect(r.out).toContain('Demo Track 1');
  });

  it('prints settings for each AI app that point at this command', async () => {
    const [cursor, lm, none] = await Promise.all([run('setup', 'cursor', '--read-only'), run('setup', 'lmstudio'), run('setup', 'winamp')]);
    const config = JSON.parse(cursor.out.slice(cursor.out.indexOf('{')));
    expect(config.mcpServers.rekordbox).toEqual({ command: 'node', args: [CLI, '--read-only'] });
    expect(lm.out).toContain('"small"');
    expect(none.code).toBe(2);
  });

  it('is the MCP server when an app starts it', async () => {
    const client = await connect('some-app', []);
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(30);
    await client.close();
  });

  it('offers a small tool set that is a tenth of the size, cannot edit, and forgives sloppy arguments', async () => {
    const client = await connect('local-model', ['--tools', 'small']);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(SMALL_TOOLS).sort());
    expect(JSON.stringify(tools).length).toBeLessThan(5_000);
    const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean; structuredContent?: unknown };
    const found = await call('find_tracks', { query: 'bicep glue echo', limit: '2' });
    expect(found.structuredContent).toBeUndefined();
    const id = JSON.parse(found.content[0]!.text).tracks[0].id;
    expect(JSON.parse((await call('get_track', { track: Number(id) })).content[0]!.text).title).toBe('Glue Echo');
    const set = await call('build_set', { durationMin: '30', genre: null, playlist: '', save: 'false' });
    expect(set.isError).toBeFalsy();
    expect(set.content[0]!.text).toContain('call build_set again with the same options');
    expect(set.content[0]!.text).not.toContain('trackIds');
    await client.close();
  });

  it('sends the short text, not the panel data, to apps without a panel', async () => {
    const [codex, other] = await Promise.all([connect('codex-mcp-client', []), connect('claude-ai', [])]);
    const args = { name: 'search_tracks', arguments: { text: 'glue' } };
    expect((await codex.callTool(args)).structuredContent).toBeUndefined();
    expect((await other.callTool(args)).structuredContent).toBeDefined();
    await Promise.all([codex.close(), other.close()]);
  });

  it('answers from the made-up library with --demo', async () => {
    const [stats, both] = await Promise.all([run('stats', '--demo', '--json'), run('stats', '--demo', '--library', '/x')]);
    expect(stats.code).toBe(0);
    expect(JSON.parse(stats.out).tracks).toBeGreaterThan(100);
    expect(both.code).toBe(2);
  });

  it('hides every editing tool with --read-only', async () => {
    const client = await connect('some-app', ['--read-only']);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('search_tracks');
    expect(names).not.toContain('retag_tracks');
    expect(names).not.toContain('export_to_usb');
    await client.close();
  });
});

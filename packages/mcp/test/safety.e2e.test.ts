/** Read-only mode and beta labels, against the built extension over stdio. */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BETA_TOOLS, WRITE_TOOLS } from '../src/safety.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVER = join(ROOT, 'packages', 'mcp', 'dist', 'bundle', 'server', 'index.mjs');
const FIX = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'small', 'master.db');
const field = JSON.parse(readFileSync(join(ROOT, 'docs', 'data', 'field-tests.json'), 'utf8')) as {
  needed: number;
  features: Array<{ id: string; status: string; tools: string[]; tests: string[] }>;
  tests: Record<string, string>;
  results: Array<{ test: string; ok: boolean; by: string; link: string }>;
};

async function start(env: Record<string, string>): Promise<{ client: Client; lib: string }> {
  const home = mkdtempSync(join(tmpdir(), 'rbc-safety-'));
  const lib = join(home, 'lib');
  mkdirSync(lib);
  copyFileSync(FIX, join(lib, 'master.db'));
  const client = new Client({ name: 'e2e-safety', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { ...process.env, RBC_LIBRARY_PATH: lib, HOME: home, USERPROFILE: home, APPDATA: home, XDG_DATA_HOME: join(home, 'data'), RBC_UPDATE_CHECK: 'false', ...env } as Record<string, string>,
      stderr: 'pipe',
    }),
  );
  return { client, lib };
}
const text = (r: unknown): string => (r as { content: Array<{ text: string }> }).content[0]!.text;

describe.skipIf(!existsSync(SERVER))('read-only mode over stdio', () => {
  let ro: Client;
  let rw: Client;
  let lib: string;
  beforeAll(async () => {
    ({ client: ro, lib } = await start({ RBC_READ_ONLY: 'true' }));
    ({ client: rw } = await start({ RBC_READ_ONLY: '${user_config.read_only}' }));
  });
  afterAll(async () => {
    await ro?.close();
    await rw?.close();
  });

  it('hides exactly the write tools and leaves nothing marked destructive', async () => {
    const on = (await ro.listTools()).tools;
    const off = (await rw.listTools()).tools.map((t) => t.name);
    expect(off.filter((n) => !on.some((t) => t.name === n)).sort()).toEqual([...WRITE_TOOLS].sort());
    expect(on.filter((t) => t.annotations?.destructiveHint).map((t) => t.name)).toEqual([]);
  });

  it('turns no new plugin on, but can still turn one off', async () => {
    const on = await ro.callTool({ name: 'set_plugin', arguments: { id: 'any-plugin', on: true } });
    expect(on.isError).toBe(true);
    expect(JSON.stringify(on.content)).toContain('Read-only mode is on');
    const off = await ro.callTool({ name: 'set_plugin', arguments: { id: 'any-plugin', on: false } });
    expect(JSON.stringify(off.content)).not.toContain('Read-only mode is on');
  });

  it('tells Claude and the setup checklist', async () => {
    expect(ro.getInstructions()).toContain('READ-ONLY MODE IS ON');
    expect(rw.getInstructions()).not.toContain('READ-ONLY MODE IS ON');
    expect(text(await ro.callTool({ name: 'check_setup', arguments: {} }))).toContain('Read-only mode: On');
    expect(text(await rw.callTool({ name: 'check_setup', arguments: {} }))).toContain('Read-only mode: Off');
  });

  it('still reads, but refuses to repair, and the library keeps every byte', async () => {
    const before = readFileSync(join(lib, 'master.db'));
    expect((await ro.callTool({ name: 'search_tracks', arguments: { text: 'a' } })).isError).toBeFalsy();
    const pl = (await ro.callTool({ name: 'get_playlist', arguments: { playlist: 'Friday Warmup' } })) as { structuredContent?: Record<string, unknown> };
    expect(pl.structuredContent?.reorderable).toBe(false);
    const r = (await ro.callTool({ name: 'repair_library', arguments: { action: 'restore_backup', backup: 'x' } })) as { isError?: boolean };
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Read-only mode is on');
    expect(readFileSync(join(lib, 'master.db')).equals(before)).toBe(true);
  });

  it('still reports on missing files and conversions, but writes no Serato crates', async () => {
    const found = await ro.callTool({ name: 'rescue_missing_files', arguments: { trackIds: ['1'] } });
    expect(found.isError).toBeFalsy();
    expect(text(found)).not.toContain('planId');
    const cues = await ro.callTool({ name: 'suggest_cues', arguments: { track: '1', addToExisting: true } });
    expect(cues.isError).toBeFalsy();
    expect((await ro.callTool({ name: 'export_dj_library', arguments: { app: 'serato' } })).isError).toBeFalsy();
    const r = await ro.callTool({ name: 'export_dj_library', arguments: { app: 'serato', confirm: true } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Read-only mode is on');
    expect(existsSync(join(lib, '..', 'Music', '_Serato_'))).toBe(false);
  });

  it('labels beta tools in their title and description', async () => {
    for (const t of (await rw.listTools()).tools) {
      const beta = t.name in BETA_TOOLS;
      expect([t.name, /\(beta\)$/.test(t.title ?? ''), /BETA:/.test(t.description ?? '')]).toEqual([t.name, beta, beta]);
    }
  });
});

describe('beta evidence', () => {
  it('beta tools in the code match docs/data/field-tests.json', () => {
    const listed = field.features.filter((f) => f.status === 'beta').flatMap((f) => f.tools);
    expect(listed.sort()).toEqual(Object.keys(BETA_TOOLS).sort());
  });

  it('nothing leaves beta without enough different people confirming every test', () => {
    for (const r of field.results) {
      expect(field.tests).toHaveProperty(r.test);
      expect(r.link).toMatch(/^https:\/\/github\.com\/byw1\/rekordbox-mcp\//);
    }
    for (const f of field.features) {
      for (const t of f.tests) expect(field.tests).toHaveProperty(t);
      if (f.status === 'beta') continue;
      for (const t of f.tests) expect(new Set(field.results.filter((r) => r.test === t && r.ok).map((r) => r.by)).size).toBeGreaterThanOrEqual(field.needed);
    }
  });
});

import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RekordboxLibrary } from '@rekordbox-companion/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PluginHost } from '../src/host.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const FIXTURE = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'small');

function setup(...examples: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'rbc-plug-'));
  for (const e of examples) cpSync(join(ROOT, 'examples', 'plugins', e), join(dir, 'plugins', e), { recursive: true });
  return new PluginHost({ dir });
}

function write(host: PluginHost, id: string, code: string, rc: Record<string, unknown> = {}, folder = id) {
  mkdirSync(join(host.folder, folder), { recursive: true });
  writeFileSync(join(host.folder, folder, 'package.json'), JSON.stringify({ name: id, version: '1.0.0', rekordboxCompanion: { apiVersion: 1, permissions: ['library:read'], ...rc } }));
  writeFileSync(join(host.folder, folder, 'index.mjs'), code);
}

const status = async (h: PluginHost, id: string) => (await h.list()).find((p) => p.id === id)!;

describe('turning plugins on', () => {
  it('runs nothing until the DJ turns a plugin on', async () => {
    const h = setup();
    const marker = join(h.dir, 'ran');
    write(h, 'sneaky', `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, ''); export default {};`);
    expect((await status(h, 'sneaky')).status).toBe('off');
    await h.load();
    expect(h.loaded.size).toBe(0);
    expect(existsSync(marker)).toBe(false);
    await h.setEnabled('sneaky', true);
    await h.load();
    expect(existsSync(marker)).toBe(true);
    await h.setEnabled('sneaky', false);
    await h.load();
    expect(h.loaded.size).toBe(0);
  });

  it('turns a plugin off again when any of its files change', async () => {
    const h = setup('hello-crate');
    await h.setEnabled('hello-crate', true);
    appendFileSync(join(h.folder, 'hello-crate', 'index.mjs'), '\n// changed');
    await h.load();
    expect(h.loaded.size).toBe(0);
    expect((await status(h, 'hello-crate')).status).toBe('changed');
    await h.setEnabled('hello-crate', true);
    await h.load();
    expect(h.loaded.size).toBe(1);
  });

  it('refuses files swapped while the DJ was deciding', async () => {
    const h = setup('hello-crate');
    const { hash } = await h.describe('hello-crate');
    appendFileSync(join(h.folder, 'hello-crate', 'index.mjs'), '\n// changed');
    await expect(h.setEnabled('hello-crate', true, hash)).rejects.toThrow(/changed/);
  });

  it('only looks at folders inside the plugins folder', async () => {
    const h = setup('hello-crate');
    await expect(h.describe('../plugins/hello-crate')).rejects.toThrow(/no plugin/);
  });
});

describe('bad plugins', () => {
  it('are explained, and never stop the others', async () => {
    const h = setup('hello-crate');
    write(h, 'throws', 'throw new Error("boom")');
    write(h, 'bad-tool', 'export default { tools: [{ name: "Not Valid" }] }');
    write(h, 'greedy', 'export default { exporters: [{ id: "x", title: "x", description: "x", extension: "txt", write: () => "" }] }');
    for (const id of ['hello-crate', 'throws', 'bad-tool', 'greedy']) await h.setEnabled(id, true);
    await h.load();
    expect([...h.loaded.keys()]).toEqual(['hello-crate']);
    expect((await status(h, 'throws')).problem).toBe('boom');
    expect((await status(h, 'bad-tool')).problem).toMatch(/tools\[0\]\.name/);
    expect((await status(h, 'greedy')).problem).toMatch(/files:export/);
  });

  it('are refused before any code runs when package.json is wrong', async () => {
    const h = setup();
    write(h, 'future', '', { apiVersion: 2 });
    write(h, 'outside', '', { entry: '../future/index.mjs' });
    write(h, 'wants-more', '', { permissions: ['network'] });
    write(h, 'renamed', '', {}, 'other-name');
    for (const [folder, why] of [['future', /version 2/], ['outside', /inside/], ['wants-more', /network/], ['other-name', /same name/]] as const) {
      expect((await status(h, folder)).problem).toMatch(why);
      await expect(h.setEnabled(folder, true)).rejects.toThrow(why);
    }
  });

  it.skipIf(process.platform === 'win32')('can\'t hide files behind links', async () => {
    const h = setup('hello-crate');
    symlinkSync(join(ROOT, 'package.json'), join(h.folder, 'hello-crate', 'data.json'));
    await expect(h.setEnabled('hello-crate', true)).rejects.toThrow(/link/);
  });
});

describe('what a plugin sees', () => {
  let lib: RekordboxLibrary;
  beforeAll(async () => {
    lib = await RekordboxLibrary.open({ path: FIXTURE });
  });
  afterAll(() => lib.close());

  it('a read-only copy of the library', async () => {
    const h = setup('wedding-tools');
    await h.setEnabled('wedding-tools', true);
    await h.load();
    const { library } = h.context(h.loaded.get('wedding-tools')!, lib);
    const t = library.tracks[0]!;
    expect(() => ((t as { title: string }).title = 'x')).toThrow();
    expect(() => t.myTags.push('x')).toThrow();
    expect(library.track(t.id)).toBe(t);
    expect(library.energy(t)).toBeGreaterThan(0);
    expect(library.search({ limit: 3 })).toHaveLength(3);
    expect(library.tracks.some((x) => '_key' in x)).toBe(false);
  });

  it('nothing from the library without permission', async () => {
    const h = setup();
    write(h, 'blind', 'export default {}', { permissions: [] });
    await h.setEnabled('blind', true);
    await h.load();
    const { library } = h.context(h.loaded.get('blind')!, lib);
    expect(() => library.tracks).toThrow(/library:read/);
  });

  it('its own small store, shared between apps', async () => {
    const h = setup('hello-crate');
    await h.setEnabled('hello-crate', true);
    await h.load();
    const p = h.loaded.get('hello-crate')!;
    h.context(p, lib).state.set('n', 2);
    expect(h.context(p, lib).state.get('n')).toBe(2);
    expect(h.context(p, lib).state.get('toString')).toBeUndefined();
    expect(JSON.parse(readFileSync(join(h.dir, 'plugin-data', 'hello-crate.json'), 'utf8'))).toEqual({ n: 2 });
    // Keeping notes doesn't count as the plugin changing.
    expect((await status(h, 'hello-crate')).status).toBe('on');
  });
});

#!/usr/bin/env node
/**
 * Helps plugin authors (see docs/guide/plugins.md).
 *
 *   npm run plugin -- new my-plugin          # start one in ./my-plugin from the hello-crate example
 *   npm run plugin -- check ./my-plugin      # load it and try its crates, shapes, exports and keys on a made-up library
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [command, target] = process.argv.slice(2);

function stop(message) {
  console.error(message);
  process.exit(1);
}

if (command === 'new' && target) {
  const dir = resolve(target);
  const id = basename(dir);
  if (!/^[a-z][a-z0-9-]{1,23}$/.test(id)) stop(`"${id}" is not a valid name: use 2–24 lowercase letters, digits and dashes, starting with a letter.`);
  if (existsSync(dir)) stop(`${dir} already exists.`);
  cpSync(join(root, 'examples/plugins/hello-crate'), dir, { recursive: true });
  const file = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(pkg, { name: id, version: '0.1.0', description: 'What your plugin does, in one sentence.', author: '' });
  pkg.rekordboxCompanion.name = id;
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
  console.log(`Created ${dir}\nEdit index.mjs, then: npm run plugin -- check ${target}`);
} else if (command === 'check' && target) {
  const src = resolve(target);
  if (!existsSync(join(src, 'package.json'))) stop(`${src} has no package.json.`);
  let core, api;
  try {
    core = await import('../packages/core/dist/index.js');
    api = await import('../packages/plugin-api/dist/host.js');
  } catch {
    stop('Build first: npm install && npm run build');
  }
  const dir = mkdtempSync(join(tmpdir(), 'rbc-plugin-check-'));
  let failed = false;
  const step = async (what, fn) => {
    try {
      console.log(`✓ ${what}${(await fn()) ?? ''}`);
    } catch (e) {
      failed = true;
      console.log(`✗ ${what}: ${e.message}`);
    }
  };
  try {
    const id = basename(src);
    cpSync(src, join(dir, 'plugins', id), { recursive: true });
    const host = new api.PluginHost({ dir, log: (m) => console.log(`  ${m}`) });
    await step('package.json and files', () => host.setEnabled(id, true));
    await host.load();
    const plugin = host.loaded.get(id);
    if (!plugin) {
      if (host.failures.has(id)) console.log(`✗ ${host.failures.get(id)}`);
      failed = true;
    } else {
      const sample = await core.buildSampleLibrary(readFileSync(join(root, 'packages/core/test/fixtures/small/master.db')), { tracks: 500, seed: 7, gigs: 6 });
      writeFileSync(join(dir, 'master.db'), sample.bytes);
      const lib = await core.RekordboxLibrary.openFile(join(dir, 'master.db'));
      const ctx = host.context(plugin, lib);
      for (const c of plugin.def.crates) await step(`crate "${c.name}"`, () => `: ${c.build(ctx.library).length} of ${ctx.library.tracks.length} sample tracks`);
      for (const s of plugin.def.setShapes) {
        await step(`set shape "${s.id}"`, () => {
          const e = [0, 0.25, 0.5, 0.75, 1].map((p) => s.curve(p));
          if (!e.every((x) => Number.isFinite(x) && x >= 1 && x <= 10)) throw new Error(`energy must be 1–10, got ${e.join(', ')}`);
          return `: energy ${e.join(' → ')}`;
        });
      }
      for (const x of plugin.def.exporters) await step(`export "${x.title}"`, () => `: ${x.write({ name: 'Test', tracks: ctx.library.tracks.slice(0, 5) }).length} characters or bytes for 5 tracks`);
      const now = ctx.library.lastPlayed() ?? null;
      for (const k of plugin.def.keys) await step(`Stream Deck key "${k.name}"`, () => `: ${JSON.stringify(k.face({ ...ctx, nowPlaying: now, activeSet: null }))}`);
      for (const t of plugin.def.tools) console.log(`• tool ${id}__${t.name}: try it in Claude, or in the MCP Inspector`);
      for (const p of plugin.def.prompts) await step(`prompt "${p.title}"`, () => void String(p.text({})));
      lib.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (failed) process.exit(1);
} else {
  console.log('Usage:\n  npm run plugin -- new <folder>\n  npm run plugin -- check <folder>');
  process.exit(command ? 1 : 0);
}

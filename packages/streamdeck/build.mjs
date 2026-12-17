// Builds the Stream Deck plugin into the .sdPlugin folder and packs a .streamDeckPlugin.
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const plugin = join(here, 'com.byw1.rekordbox-companion.sdPlugin');
const bin = join(plugin, 'bin');
rmSync(bin, { recursive: true, force: true });
rmSync(join(plugin, 'logs'), { recursive: true, force: true }); // never ship local logs
mkdirSync(bin, { recursive: true });

await build({
  entryPoints: [join(here, 'src', 'plugin.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(bin, 'plugin.js'),
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
});
// Library engine worker (decrypts and indexes off the plugin's main thread); found next to plugin.js.
await build({
  entryPoints: [join(here, '..', 'core', 'src', 'engine-worker.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(bin, 'engine-worker.js'),
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
});
writeFileSync(join(bin, 'package.json'), JSON.stringify({ type: 'module' }));
const wasm = join(dirname(require.resolve('@sqlite.org/sqlite-wasm/package.json')), 'dist', 'sqlite3.wasm');
copyFileSync(wasm, join(bin, 'sqlite3.wasm'));

// Bundled profiles (see docs/streamdeck.md): every file must be registered and vice versa.
const manifest = JSON.parse(readFileSync(join(plugin, 'manifest.json'), 'utf8'));
const registered = new Set((manifest.Profiles ?? []).map((p) => p.Name));
const profileDir = join(plugin, 'profiles');
const files = existsSync(profileDir) ? readdirSync(profileDir).filter((f) => f.endsWith('.streamDeckProfile')).map((f) => `profiles/${f.replace(/\.streamDeckProfile$/, '')}`) : [];
for (const f of files) if (!registered.has(f)) throw new Error(`${f}.streamDeckProfile is not listed in manifest.json "Profiles"`);
for (const r of registered) if (!existsSync(join(plugin, `${r}.streamDeckProfile`))) throw new Error(`manifest.json lists profile "${r}" but ${r}.streamDeckProfile is missing`);

if (!process.argv.includes('--no-pack')) {
  const outDir = join(here, '..', '..', 'out');
  mkdirSync(outDir, { recursive: true });
  const cli = join(here, '..', '..', 'node_modules', '@elgato', 'cli', 'bin', 'streamdeck.mjs');
  execFileSync(process.execPath, [cli, 'pack', plugin, '--output', outDir, '--force'], { stdio: 'inherit' });
}
console.log('built', plugin);

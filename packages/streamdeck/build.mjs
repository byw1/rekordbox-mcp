// Builds the Stream Deck plugin into the .sdPlugin folder and packs a .streamDeckPlugin.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
writeFileSync(join(bin, 'package.json'), JSON.stringify({ type: 'module' }));
const wasm = join(dirname(require.resolve('@sqlite.org/sqlite-wasm/package.json')), 'dist', 'sqlite3.wasm');
copyFileSync(wasm, join(bin, 'sqlite3.wasm'));

if (!process.argv.includes('--no-pack')) {
  const outDir = join(here, '..', '..', 'out');
  mkdirSync(outDir, { recursive: true });
  const cli = join(here, '..', '..', 'node_modules', '@elgato', 'cli', 'bin', 'streamdeck.mjs');
  execFileSync(process.execPath, [cli, 'pack', plugin, '--output', outDir, '--force'], { stdio: 'inherit' });
}
console.log('built', plugin);

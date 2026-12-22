// Builds the Claude Desktop extension: bundles the server and panel, then packs a .mcpb.
import { build } from 'esbuild';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist', 'bundle');
const require = createRequire(import.meta.url);
rmSync(join(here, 'dist'), { recursive: true, force: true });
mkdirSync(join(out, 'server'), { recursive: true });

// 1. Panel (MCP App): one self-contained HTML file.
const ui = await build({
  entryPoints: [join(here, 'ui', 'panel.ts')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  write: false,
  legalComments: 'none',
});
const js = ui.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = readFileSync(join(here, 'ui', 'panel.html'), 'utf8').replace('/*__PANEL_JS__*/', () => js);
writeFileSync(join(out, 'server', 'panel.html'), html);

// 2. Server: one ESM file plus the SQLite WebAssembly binary.
await build({
  entryPoints: [join(here, 'src', 'index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  outfile: join(out, 'server', 'index.mjs'),
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
  minify: false,
});
// Library engine worker (decrypts and indexes off the main thread); found next to index.mjs.
await build({
  entryPoints: [join(here, '..', 'core', 'src', 'engine-worker.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  outfile: join(out, 'server', 'engine-worker.mjs'),
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
});
const wasm = join(dirname(require.resolve('@sqlite.org/sqlite-wasm/package.json')), 'dist', 'sqlite3.wasm');
copyFileSync(wasm, join(out, 'server', 'sqlite3.wasm'));

// 3. Manifest, icon, licence.
copyFileSync(join(here, 'manifest.json'), join(out, 'manifest.json'));
copyFileSync(join(here, 'assets', 'icon.png'), join(out, 'icon.png'));
copyFileSync(join(here, '..', '..', 'LICENSE'), join(out, 'LICENSE'));

// 4. Pack.
if (!process.argv.includes('--no-pack')) {
  const target = join(here, '..', '..', 'out', 'Rekordbox-Companion.mcpb');
  mkdirSync(dirname(target), { recursive: true });
  const cli = join(here, '..', '..', 'node_modules', '@anthropic-ai', 'mcpb', 'dist', 'cli', 'cli.js');
  execFileSync(process.execPath, [cli, 'pack', out, target], { stdio: 'inherit' });
}
// 5. Command line (`rekordbox-companion`): starts index.mjs, or answers directly.
// Built after packing: the npm package ships it, the Claude Desktop extension has no use for it.
await build({
  entryPoints: [join(here, 'src', 'cli.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  outfile: join(out, 'server', 'cli.mjs'),
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
});
chmodSync(join(out, 'server', 'cli.mjs'), 0o755);
console.log('built', out);

/**
 * Builds the live demo (the real server, core and panel, bundled for the
 * browser) into a folder. Works from TypeScript source, so the website job
 * doesn't need a full build first.
 *
 *   node web/try/build.mjs [outDir]      (default: _site/try)
 */
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const shim = (f) => join(here, 'shims', f);

const NODE = {
  fs: 'fs.ts',
  'fs/promises': 'fs.ts',
  crypto: 'crypto.ts',
  os: 'node.ts',
  url: 'node.ts',
  zlib: 'node.ts',
  v8: 'node.ts',
  child_process: 'node.ts',
  worker_threads: 'node.ts',
};

/** Swaps Node modules and the encrypted-file layer for their in-browser stand-ins. */
export const browserShims = {
  name: 'browser-shims',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, ({ path }) => {
      const name = path.slice(5);
      if (name === 'path') return { path: createRequire(import.meta.url).resolve('path-browserify') };
      if (NODE[name]) return { path: shim(NODE[name]) };
      return { errors: [{ text: `The live demo has no stand-in for ${path}. Add one in web/try/shims/.` }] };
    });
    b.onResolve({ filter: /^\.\/sqlcipher\.js$/ }, () => ({ path: shim('sqlcipher.ts') }));
    // Workspace packages from source: '@rekordbox-companion/core' or '@rekordbox-companion/plugin-api/host'.
    b.onResolve({ filter: /^@rekordbox-companion\// }, ({ path }) => {
      const [, pkg, file = 'index'] = path.split('/');
      return { path: join(root, 'packages', pkg, 'src', `${file}.ts`) };
    });
  },
};

export async function buildTry(out) {
  mkdirSync(out, { recursive: true });
  const common = { bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'none', logLevel: 'warning' };
  await build({ ...common, entryPoints: [join(here, 'app.ts')], outfile: join(out, 'app.js'), inject: [shim('globals.ts')], plugins: [browserShims], define: { global: 'globalThis' } });

  // The same panel file the extension ships (see packages/mcp/build.mjs).
  const ui = await build({ ...common, entryPoints: [join(root, 'packages/mcp/ui/panel.ts')], write: false });
  const js = ui.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  writeFileSync(join(out, 'panel.html'), readFileSync(join(root, 'packages/mcp/ui/panel.html'), 'utf8').replace('/*__PANEL_JS__*/', () => js));

  const wasm = join(dirname(createRequire(join(root, 'packages/core/package.json')).resolve('@sqlite.org/sqlite-wasm/package.json')), 'dist', 'sqlite3.wasm');
  copyFileSync(wasm, join(out, 'sqlite3.wasm'));
  // The page asks for app.js by version, so a returning visitor never mixes old and new files.
  const version = Date.now().toString(36);
  writeFileSync(join(out, 'index.html'), readFileSync(join(here, 'index.html'), 'utf8').replace('</body>', `<script type="module" src="app.js?v=${version}"></script>\n</body>`));
  return Object.fromEntries(['app.js', 'panel.html', 'sqlite3.wasm'].map((f) => [f, statSync(join(out, f)).size]));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const out = resolve(process.argv[2] ?? join(root, '_site', 'try'));
  const sizes = await buildTry(out);
  console.log(`live demo in ${out}:`, Object.entries(sizes).map(([f, n]) => `${f} ${Math.round(n / 1024)} KB`).join(', '));
}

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

const isName = (n) => /^[A-Za-z_$][\w$]*$/.test(n) && n !== 'default';

/**
 * A Node module for the browser: our stand-in, plus a stub for every other
 * name the real module has. A stub only fails if the demo calls it, so new
 * code that imports more of Node still builds.
 */
async function nodeModule(name) {
  const file = NODE[name] && shim(NODE[name]);
  let have = [];
  if (file) {
    const { metafile } = await build({ entryPoints: [file], bundle: true, external: ['*'], format: 'esm', write: false, metafile: true, outdir: 'x' });
    have = Object.values(metafile.outputs)[0].exports;
  }
  const stubs = Object.keys(await import(`node:${name}`)).filter((n) => isName(n) && !have.includes(n));
  return [
    `const off = (name) => function () { throw new Error(name + ' is not available in the live demo'); };`,
    file ? `export * from ${JSON.stringify(file)};` : '',
    ...stubs.map((n) => `const _${n} = /* @__PURE__ */ off(${JSON.stringify(`${name}.${n}`)}); export { _${n} as ${n} };`),
    have.includes('default') ? `export { default } from ${JSON.stringify(file)};` : 'export default {};',
  ].join('\n');
}

/** Swaps Node modules and the encrypted-file layer for their in-browser stand-ins. */
export const browserShims = {
  name: 'browser-shims',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, ({ path }) => {
      const name = path.slice(5);
      if (name === 'path') return { path: createRequire(import.meta.url).resolve('path-browserify') };
      return { path: name, namespace: 'node-stand-in' };
    });
    b.onLoad({ filter: /.*/, namespace: 'node-stand-in' }, async ({ path }) => ({ contents: await nodeModule(path), resolveDir: here }));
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

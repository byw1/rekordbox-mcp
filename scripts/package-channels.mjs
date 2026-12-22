#!/usr/bin/env node
/**
 * Packages the built Claude extension for every other way people install it.
 * Run `npm run build` first; nothing here uploads anything.
 *
 *   node scripts/package-channels.mjs npm            out/npm/ and out/rekordbox-companion.tgz (npm, Homebrew)
 *   node scripts/package-channels.mjs plugin         out/claude-plugin/ (Claude Code and Claude's plugin directory)
 *   node scripts/package-channels.mjs windows        out/rekordbox-companion-windows-x64.zip (winget; run on Windows)
 *   node scripts/package-channels.mjs manifests DIR  out/server.json, out/rekordbox-companion.rb and out/winget/,
 *                                                    with checksums of the released files in DIR
 *   node scripts/package-channels.mjs check          start the npm package and check that it answers
 *
 * See docs/publishing.md for where each one goes.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'out');
const bundle = join(root, 'packages', 'mcp', 'dist', 'bundle');
const REPO = 'https://github.com/byw1/rekordbox-mcp';
const SITE = 'https://byw1.github.io/rekordbox-mcp/';
const NAME = 'rekordbox-companion';
const REGISTRY_NAME = 'io.github.byw1/rekordbox-companion';
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const TGZ = `${NAME}.tgz`;
const WIN_ZIP = `${NAME}-windows-x64.zip`;
const MCPB = 'Rekordbox-Companion.mcpb';
const KEYWORDS = ['mcp', 'mcp-server', 'model-context-protocol', 'rekordbox', 'dj', 'claude', 'music-library', 'pioneer-dj', 'stream-deck'];
/** The command-line entry when the build has one, else the plain MCP server. */
const entry = () => (existsSync(join(bundle, 'server', 'cli.mjs')) ? 'cli.mjs' : 'index.mjs');

const json = (file, data) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
};
const fresh = (dir) => {
  if (!existsSync(join(bundle, 'server', 'index.mjs'))) throw new Error('Run `npm run build` first.');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
};
const legal = (dir) => {
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) copyFileSync(join(root, f), join(dir, f));
};

function npm() {
  const dir = fresh(join(out, 'npm'));
  cpSync(join(bundle, 'server'), join(dir, 'server'), { recursive: true });
  const bin = join(dir, 'server', entry());
  const code = readFileSync(bin, 'utf8');
  if (!code.startsWith('#!')) writeFileSync(bin, `#!/usr/bin/env node\n${code}`);
  chmodSync(bin, 0o755);
  legal(dir);
  // npm shows this README on the package page, where relative links don't resolve.
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
    .replace(/(src=")(?!https?:)([^"]+)/g, `$1https://raw.githubusercontent.com/byw1/rekordbox-mcp/main/$2`)
    .replace(/(href=")(?!https?:|#)([^"]+)/g, `$1${REPO}/blob/main/$2`)
    .replace(/(\]\()(?!https?:|#)([^)]+)/g, `$1${REPO}/blob/main/$2`);
  writeFileSync(join(dir, 'README.md'), readme);
  json(join(dir, 'package.json'), {
    name: NAME,
    version,
    description: 'MCP server for your Rekordbox DJ library: search tracks, plan sets that mix, and edit safely with preview, backup and undo.',
    mcpName: REGISTRY_NAME,
    type: 'module',
    bin: { [NAME]: `server/${entry()}` },
    files: ['server', 'THIRD_PARTY_NOTICES.md'],
    engines: { node: '>=20' },
    license: 'MIT',
    author: 'byw1 (https://github.com/byw1)',
    repository: { type: 'git', url: `git+${REPO}.git` },
    homepage: SITE,
    bugs: `${REPO}/issues`,
    keywords: KEYWORDS,
  });
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const made = execFileSync(npmBin, ['pack', '--silent', '--pack-destination', out], { cwd: dir, shell: process.platform === 'win32' }).toString().trim().split('\n').pop();
  copyFileSync(join(out, made), join(out, TGZ));
  rmSync(join(out, made));
  console.log(`out/${TGZ}`);
}

function plugin() {
  const dir = fresh(join(out, 'claude-plugin'));
  cpSync(join(bundle, 'server'), join(dir, 'server'), { recursive: true });
  legal(dir);
  mkdirSync(join(dir, '.claude-plugin'));
  copyFileSync(join(root, 'packages', 'mcp', 'assets', 'icon.png'), join(dir, '.claude-plugin', 'icon.png'));
  json(join(dir, '.claude-plugin', 'plugin.json'), {
    name: NAME,
    displayName: 'Rekordbox Companion',
    version,
    description: 'Search your Rekordbox DJ library, plan sets that mix, and tidy playlists and tags with preview, backup and undo.',
    author: { name: 'byw1', url: 'https://github.com/byw1' },
    homepage: SITE,
    repository: REPO,
    license: 'MIT',
    keywords: KEYWORDS,
  });
  json(join(dir, '.mcp.json'), {
    mcpServers: { [NAME]: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server/index.mjs'] } },
  });
  writeFileSync(
    join(dir, 'README.md'),
    `# Rekordbox Companion

Talk to your Rekordbox 6 or 7 library in Claude: search tracks in plain English, plan sets that stay in key and in tempo,
see what you played at past gigs, and tidy playlists, ratings and tags.

Install: \`/plugin install rekordbox-companion --marketplace byw1/rekordbox-mcp\`

Try: "Check my Rekordbox setup", "What mixes well after Bicep - Glue?" or "Build me a 90-minute warm-up and save it".

Needs Node 20 or newer, and a Rekordbox library on the same computer.

## What it runs and where data goes

- It starts one local MCP server, \`server/index.mjs\`, bundled from the TypeScript source at ${REPO}. \`server/sqlite3.wasm\` is the official SQLite WebAssembly build.
- It reads your library from a private copy in memory. It changes the library only after you confirm a preview, only while Rekordbox is closed, and after a verified backup. Changes can be undone.
- Once a day it asks GitHub whether a newer version exists. Set \`RBC_UPDATE_CHECK=false\` to turn that off.
- When you ask it to import a playlist link from Spotify, Beatport or SoundCloud, it downloads that public page.
- Usage statistics are off unless you turn them on, and there is no server to send them to.

Privacy policy: ${REPO}/blob/main/docs/privacy.md

Unofficial. Not affiliated with AlphaTheta or Pioneer DJ. MIT licence.
`,
  );
  console.log('out/claude-plugin/');
}

/**
 * A folder with one .exe (Node's official single-executable format) that loads
 * the same server files sitting next to it, so nobody has to install Node.
 */
async function windows() {
  if (process.platform !== 'win32' && !process.argv.includes('--any-os')) throw new Error('Run this on Windows: the .exe is made from the Node that runs it.');
  const dir = fresh(join(out, 'windows'));
  cpSync(join(bundle, 'server'), join(dir, 'server'), { recursive: true });
  legal(dir);
  // Code inside the .exe can't use import(), but an ordinary file next to it can.
  writeFileSync(join(dir, 'server', 'start.cjs'), `import('./${entry()}');\n`);
  const work = mkdtempSync(join(tmpdir(), 'rbc-sea-'));
  writeFileSync(
    join(work, 'main.cjs'),
    `const { createRequire } = require('node:module');
const { realpathSync } = require('node:fs');
const { dirname, join } = require('node:path');
const home = dirname(realpathSync(process.execPath)); // winget may start us through a link
createRequire(join(home, 'server', 'start.cjs'))('./start.cjs');
`,
  );
  json(join(work, 'sea.json'), { main: join(work, 'main.cjs'), output: join(work, 'sea.blob'), disableExperimentalSEAWarning: true });
  execFileSync(process.execPath, ['--experimental-sea-config', join(work, 'sea.json')], { stdio: 'inherit' });
  const exe = join(dir, `${NAME}.exe`);
  copyFileSync(process.execPath, exe);
  chmodSync(exe, 0o755);
  const { inject } = createRequire(join(root, 'package.json'))('postject');
  await inject(exe, 'NODE_SEA_BLOB', readFileSync(join(work, 'sea.blob')), { sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2' });
  rmSync(work, { recursive: true, force: true });
  await answers(exe, [], dir);
  const { zipSync } = createRequire(join(root, 'package.json'))('fflate');
  const files = {};
  const add = (rel) => (files[rel] = new Uint8Array(readFileSync(join(dir, rel))));
  [`${NAME}.exe`, 'LICENSE', 'THIRD_PARTY_NOTICES.md'].forEach(add);
  for (const f of readdirSync(join(dir, 'server'))) add(`server/${f}`);
  writeFileSync(join(out, WIN_ZIP), zipSync(files, { level: 9 }));
  console.log(`out/${WIN_ZIP}`);
}

/** Start a packaged server on the sample library and make it answer over MCP. */
async function answers(command, args, cwd) {
  const child = spawn(command, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, RBC_LIBRARY_PATH: join(root, 'packages', 'core', 'test', 'fixtures', 'small'), RBC_NO_UPDATE_CHECK: '1' },
  });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  try {
    const text = await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error('no answer in 60 seconds')), 60_000);
      const done = (f, v) => (clearTimeout(timer), f(v));
      child.on('error', (e) => done(fail, e));
      child.on('exit', (c) => done(fail, new Error(`exited early with code ${c}`)));
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += d;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const l of lines.filter(Boolean)) {
          const m = JSON.parse(l);
          if (m.id === 1) {
            send({ method: 'notifications/initialized' });
            send({ id: 2, method: 'tools/call', params: { name: 'library_overview', arguments: {} } });
          }
          if (m.id === 2) done(m.error || m.result?.isError ? fail : ok, m.error || m.result?.isError ? new Error(l) : m.result.content[0].text);
        }
      });
      send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'package-check', version: '1' } } });
    });
    console.log(`answers: ${text.split('\n')[0].slice(0, 100)}`);
  } finally {
    child.removeAllListeners('exit');
    if (child.exitCode === null) {
      const gone = new Promise((r) => child.once('close', r));
      child.kill();
      await gone;
    }
  }
}

/** Install the packed npm tarball into an empty folder, as a user would, and run its command. */
async function check() {
  const dir = mkdtempSync(join(tmpdir(), 'rbc-npm-'));
  json(join(dir, 'package.json'), { private: true });
  execFileSync('npm', ['install', '--silent', '--no-audit', '--no-fund', join(out, TGZ)], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
  await answers(process.execPath, [join(dir, 'node_modules', NAME, 'server', entry())], dir);
  rmSync(dir, { recursive: true, force: true });
}

function manifests(from) {
  const sha = (f) => createHash('sha256').update(readFileSync(join(from, f))).digest('hex');
  const url = (f) => `${REPO}/releases/download/v${version}/${f}`;
  const description = 'Search your Rekordbox library, plan DJ sets that mix, and edit with preview, backup and undo.';
  const server = {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: REGISTRY_NAME,
    title: 'Rekordbox Companion',
    description,
    version,
    websiteUrl: SITE,
    repository: { url: REPO, source: 'github' },
    icons: [{ src: `${SITE}img/icon.png`, mimeType: 'image/png' }],
    packages: [{ registryType: 'mcpb', identifier: url(MCPB), version, fileSha256: sha(MCPB), transport: { type: 'stdio' } }],
  };
  // The registry checks that the npm version exists, so only list it once we publish there.
  if (process.env.NPM_PUBLISH === 'true') server.packages.push({ registryType: 'npm', identifier: NAME, version, transport: { type: 'stdio' } });
  json(join(out, 'server.json'), server);

  writeFileSync(
    join(out, `${NAME}.rb`),
    `# Written by scripts/package-channels.mjs on each release. Do not edit by hand.
class RekordboxCompanion < Formula
  desc "MCP server for your Rekordbox DJ library"
  homepage "${SITE}"
  url "${url(TGZ)}"
  version "${version}"
  sha256 "${sha(TGZ)}"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  test do
    request = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18",' \\
              '"capabilities":{},"clientInfo":{"name":"brew","version":"1"}}}'
    assert_match "serverInfo", pipe_output(bin/"${NAME}", "#{request}\\n")
  end
end
`,
  );

  const id = 'byw1.RekordboxCompanion';
  const winget = join(out, 'winget');
  rmSync(winget, { recursive: true, force: true });
  mkdirSync(winget, { recursive: true });
  const head = (type) => `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.1.10.0.schema.json\n\nPackageIdentifier: ${id}\nPackageVersion: ${version}\n`;
  const tail = (type) => `ManifestType: ${type}\nManifestVersion: 1.10.0\n`;
  writeFileSync(join(winget, `${id}.yaml`), `${head('version')}DefaultLocale: en-US\n${tail('version')}`);
  writeFileSync(
    join(winget, `${id}.installer.yaml`),
    `${head('installer')}InstallerType: zip
NestedInstallerType: portable
NestedInstallerFiles:
- RelativeFilePath: ${NAME}.exe
  PortableCommandAlias: ${NAME}
ArchiveBinariesDependOnPath: true
Commands:
- ${NAME}
Installers:
- Architecture: x64
  InstallerUrl: ${url(WIN_ZIP)}
  InstallerSha256: ${sha(WIN_ZIP).toUpperCase()}
${tail('installer')}`,
  );
  writeFileSync(
    join(winget, `${id}.locale.en-US.yaml`),
    `${head('defaultLocale')}PackageLocale: en-US
Publisher: byw1
PublisherUrl: https://github.com/byw1
PublisherSupportUrl: ${REPO}/issues
PrivacyUrl: ${REPO}/blob/main/docs/privacy.md
PackageName: Rekordbox Companion
PackageUrl: ${SITE}
License: MIT
LicenseUrl: ${REPO}/blob/main/LICENSE
ShortDescription: ${description}
Description: An MCP server that lets Claude and other AI apps work with your Rekordbox 6 or 7 library. Unofficial; not affiliated with AlphaTheta or Pioneer DJ.
Tags:
- dj
- mcp
- music
- rekordbox
ReleaseNotesUrl: ${REPO}/releases/tag/v${version}
${tail('defaultLocale')}`,
  );
  console.log(`out/server.json, out/${NAME}.rb and out/winget/ for v${version}`);
}

const [command, dir] = process.argv.slice(2);
if (command === 'npm') npm();
else if (command === 'plugin') plugin();
else if (command === 'windows') await windows();
else if (command === 'check') await check();
else if (command === 'manifests') manifests(resolve(dir ?? out));
else {
  console.error('Use: npm | plugin | windows | check | manifests [folder with the released files]');
  process.exit(1);
}

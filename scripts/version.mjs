#!/usr/bin/env node
/**
 * One version number for the whole project (both apps ship together).
 *
 *   npm run version:bump -- minor        # 0.1.0 → 0.2.0 (also: patch, major, or an exact 1.2.3)
 *   npm run version:bump -- --check      # exit 1 if any file disagrees with package.json
 *
 * Updates every package.json, the Claude extension manifest, the Stream Deck
 * manifest (as X.Y.Z.0), the server's VERSION constant, and moves the
 * "Unreleased" notes in CHANGELOG.md under the new version. It never tags or
 * publishes: see RELEASING.md.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const P = (p) => join(root, p);
const files = {
  json: ['package.json', 'packages/core/package.json', 'packages/plugin-api/package.json', 'packages/mcp/package.json', 'packages/streamdeck/package.json', 'packages/mcp/manifest.json'],
  sd: 'packages/streamdeck/com.byw1.rekordbox-companion.sdPlugin/manifest.json',
  server: 'packages/mcp/src/server.ts',
};
const REPO = 'https://github.com/byw1/rekordbox-mcp';
const hasTag = (v) => spawnSync('git', ['rev-parse', '-q', '--verify', `refs/tags/v${v}`], { cwd: root }).status === 0;
const current = JSON.parse(readFileSync(P('package.json'), 'utf8')).version;
const arg = process.argv[2];

// Our packages depend on each other at the exact version; npm looks for them online if they disagree.
const SCOPE = '@rekordbox-companion/';
const internalDeps = () =>
  files.json.flatMap((f) => Object.entries(JSON.parse(readFileSync(P(f), 'utf8')).dependencies ?? {}).filter(([d]) => d.startsWith(SCOPE)).map(([d, v]) => [f, d, v]));

function found() {
  const out = {};
  for (const f of files.json) out[f] = JSON.parse(readFileSync(P(f), 'utf8')).version;
  out[files.sd] = JSON.parse(readFileSync(P(files.sd), 'utf8')).Version.replace(/\.0$/, '');
  for (const [f, dep, v] of internalDeps()) out[`${f} (${dep})`] = v;
  out[files.server] = /const VERSION = '([^']+)'/.exec(readFileSync(P(files.server), 'utf8'))?.[1];
  return out;
}

if (!arg || arg === '--check') {
  const bad = Object.entries(found()).filter(([, v]) => v !== current);
  for (const [f, v] of bad) console.error(`${f}: ${v} (expected ${current})`);
  if (bad.length) process.exit(1);
  console.log(`All versions are ${current}`);
  process.exit(0);
}

const [maj, min, pat] = current.split('.').map(Number);
const next =
  arg === 'major' ? `${maj + 1}.0.0` : arg === 'minor' ? `${maj}.${min + 1}.0` : arg === 'patch' ? `${maj}.${min}.${pat + 1}` : arg;
if (!/^\d+\.\d+\.\d+$/.test(next)) {
  console.error(`Not a version: ${arg}. Use patch, minor, major or X.Y.Z.`);
  process.exit(1);
}

const editJson = (f, fn) => {
  const text = readFileSync(P(f), 'utf8');
  const indent = /^(\s+)"/m.exec(text)?.[1] ?? '  ';
  const data = JSON.parse(text);
  fn(data);
  writeFileSync(P(f), JSON.stringify(data, null, indent) + '\n');
};
// Replace in place (not re-serialised) so hand-formatted manifests keep their layout.
const setField = (f, field, value) => {
  const text = readFileSync(P(f), 'utf8');
  const re = new RegExp(`("${field}"\\s*:\\s*)"[^"]*"`);
  if (!re.test(text)) throw new Error(`${f} has no "${field}"`);
  writeFileSync(P(f), text.replace(re, `$1"${value}"`));
};
for (const f of files.json) setField(f, 'version', next);
for (const [f, dep] of internalDeps()) setField(f, dep, next);
setField(files.sd, 'Version', `${next}.0`);
writeFileSync(P(files.server), readFileSync(P(files.server), 'utf8').replace(/const VERSION = '[^']+'/, `const VERSION = '${next}'`));

// Workspace versions inside package-lock.json
try {
  editJson('package-lock.json', (d) => {
    d.version = next;
    for (const [k, v] of Object.entries(d.packages ?? {})) if (k === '' || k.startsWith('packages/')) {
      v.version = next;
      for (const d of Object.keys(v.dependencies ?? {})) if (d.startsWith(SCOPE)) v.dependencies[d] = next;
    }
  });
} catch {}

const today = new Date().toISOString().slice(0, 10);
const cl = readFileSync(P('CHANGELOG.md'), 'utf8');
if (cl.includes('## [Unreleased]')) {
  writeFileSync(
    P('CHANGELOG.md'),
    cl
      .replace('## [Unreleased]', `## [Unreleased]\n\n## [${next}] - ${today}`)
      // The first release has no earlier tag to compare with.
      .replace(/\[Unreleased\]: .*/, `[Unreleased]: ${REPO}/compare/v${next}...HEAD\n[${next}]: ${hasTag(current) ? `${REPO}/compare/v${current}...v${next}` : `${REPO}/releases/tag/v${next}`}`),
  );
}
console.log(`${current} → ${next}. Review CHANGELOG.md, then open a release PR (see RELEASING.md).`);

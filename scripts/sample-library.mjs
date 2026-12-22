#!/usr/bin/env node
/**
 * Writes a made-up, realistic Rekordbox library you can develop against.
 *
 *   npm run sample-library                     # 1,500 tracks into ./sample-library
 *   npm run sample-library -- --tracks 30000   # stress-size library
 *   npm run sample-library -- --out /tmp/lib --seed 42 --gigs 20
 *   npm run sample-library -- --analysis        # also waveforms, beat grids and phrases
 *
 * Then point the apps at it with RBC_LIBRARY_PATH (Claude extension) or the Stream Deck
 * "Library location" setting, or open it in code with
 * RekordboxLibrary.openFile('sample-library/master.db').
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    out: { type: 'string', default: 'sample-library' },
    tracks: { type: 'string', default: '1500' },
    seed: { type: 'string', default: '7' },
    gigs: { type: 'string', default: '12' },
    'music-dir': { type: 'string' },
    analysis: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (values.help) {
  console.log('Usage: npm run sample-library -- [--out dir] [--tracks n] [--seed n] [--gigs n] [--music-dir path] [--analysis]');
  process.exit(0);
}

let core;
try {
  core = await import(join(root, 'packages/core/dist/index.js'));
} catch {
  console.error('Build first: npm run build');
  process.exit(1);
}
const template = readFileSync(join(root, 'packages/core/test/fixtures/small/master.db'));
const t0 = performance.now();
const res = await core.buildSampleLibrary(template, {
  tracks: Number(values.tracks),
  seed: Number(values.seed),
  gigs: Number(values.gigs),
  musicDir: values['music-dir'],
  analysis: values.analysis,
});
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'master.db'), res.bytes);
for (const f of res.files) {
  mkdirSync(dirname(join(out, f.path)), { recursive: true });
  writeFileSync(join(out, f.path), f.data);
}
const s = res.stats;
console.log(`Sample library written to ${join(out, 'master.db')} in ${Math.round(performance.now() - t0)} ms`);
console.log(`${s.tracks} tracks · ${s.playlists} playlists · ${s.gigs} gigs · ${s.cues} cues`);

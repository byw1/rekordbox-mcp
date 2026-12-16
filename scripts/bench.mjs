#!/usr/bin/env node
/**
 * Performance benchmarks with a regression gate.
 *
 * Builds a large synthetic library (default 20,000 tracks) from the golden
 * Rekordbox 6 fixture, then times the hot paths a DJ actually waits on: unlock,
 * load, search, suggestions, set planning, duplicate finding, XML export and
 * edit preview.
 *
 * CI machines differ in speed, so every timing is divided by a fixed CPU
 * calibration workload measured in the same run; the gate compares those
 * normalised numbers with bench/baseline.json.
 *
 *   node scripts/bench.mjs                 run and compare (exit 1 on regression)
 *   node scripts/bench.mjs --update        run and write a new baseline
 *   node scripts/bench.mjs --tracks 50000  bigger library
 *
 * Needs `npm run build` first (uses packages/core/dist).
 *
 * The baseline should reflect CI hardware: some workloads (string-heavy XML
 * export) scale differently between machines than the calibration does. To
 * refresh it after an intended change, download the "bench-results" artifact
 * from the CI run and commit it as bench/baseline.json.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = await import(join(ROOT, 'packages/core/dist/index.js'));
const { decryptDatabase, encryptDatabase, MemoryDatabase, RekordboxLibrary, readSnapshotCache, fileStamp, LibraryEditor, DjBrain, planSet, findDuplicates, smartCrates, exportRekordboxXml } = core;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const N = Number(opt('--tracks', 20000));
const TOLERANCE = Number(opt('--tolerance', process.env.BENCH_TOLERANCE ?? 0.5));
const BASELINE = join(ROOT, 'bench', 'baseline.json');
const RESULTS = join(ROOT, 'bench', 'results.json');

// ------------------------------------------------------------ helpers

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function p95(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
}
/** Fastest sample: noise (GC, other processes) only ever adds time. */
function best(xs) {
  return Math.min(...xs);
}
async function time(fn, repeat = 5) {
  const out = [];
  for (let i = 0; i < repeat; i++) {
    global.gc?.(); // start every sample with a clean heap so GC pauses don't land at random
    const t0 = performance.now();
    await fn(i);
    out.push(performance.now() - t0);
  }
  return out;
}
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Fixed CPU workload: hashing, JSON and string work, like the real code. */
function calibrate() {
  const runs = [];
  const buf = Buffer.alloc(8 * 1024 * 1024, 7);
  const json = JSON.stringify(Array.from({ length: 20000 }, (_, i) => ({ id: i, title: `Track ${i}`, bpm: 120 + (i % 40) })));
  for (let r = 0; r < 7; r++) {
    const t0 = performance.now();
    createHash('sha256').update(buf).digest();
    const parsed = JSON.parse(json);
    let n = 0;
    for (const t of parsed) if (t.title.toLowerCase().includes('9')) n += t.bpm;
    parsed.sort((a, b) => b.bpm - a.bpm || a.title.localeCompare(b.title));
    runs.push(performance.now() - t0 + n * 0);
  }
  return median(runs);
}

// ------------------------------------------------------------ build a big library

const WORDS = 'night glue starry baby shine ocean drift pulse mirage velvet sunrise echo neon groove heat fever acid deep dub soul'.split(' ');
const GENRES = ['House', 'Tech House', 'Techno', 'Disco', 'Drum & Bass', 'Afro House', 'Garage', 'Ambient', 'Deep House', 'Minimal'];

async function buildLibrary(dir) {
  const src = readFileSync(join(ROOT, 'packages/core/test/fixtures/golden/rb6/master.db'));
  const dec = decryptDatabase(src, null);
  const db = await MemoryDatabase.fromBytes(dec.bytes, { writable: true });
  const r = rng(1234);
  const ts = '2024-01-01 00:00:00.000 +00:00';
  db.exec('BEGIN');
  for (let i = 1; i <= 2000; i++) db.run('INSERT INTO djmdArtist (ID, Name, UUID, created_at, updated_at) VALUES (?,?,?,?,?)', [`ba${i}`, `Artist ${i} ${WORDS[i % WORDS.length]}`, `ba${i}`, ts, ts]);
  for (let i = 0; i < GENRES.length; i++) db.run('INSERT INTO djmdGenre (ID, Name, UUID, created_at, updated_at) VALUES (?,?,?,?,?)', [`bg${i}`, GENRES[i], `bg${i}`, ts, ts]);
  for (let i = 1; i <= N; i++) {
    const w = () => WORDS[Math.floor(r() * WORDS.length)];
    const bpm = Math.round((r() < 0.15 ? 170 + r() * 6 : 115 + r() * 15) * 100);
    db.run(
      'INSERT INTO djmdContent (ID, Title, ArtistID, GenreID, KeyID, BPM, Length, Rating, ColorID, DJPlayCount, FolderPath, FileType, BitRate, StockDate, ReleaseYear, Analysed, Commnt, UUID, rb_local_deleted, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [`b${i}`, `${w()} ${w()} ${i % 97 === 0 ? '(Extended Mix)' : ''}`.trim(), `ba${1 + Math.floor(r() * 2000)}`, `bg${Math.floor(r() * GENRES.length)}`, String(1 + Math.floor(r() * 24)), bpm, 180 + Math.floor(r() * 360), Math.floor(r() * 6), String(Math.floor(r() * 9)), String(Math.floor(r() * 50)), `/Users/dj/Music/Bench/${i}.mp3`, 1, 320, `202${Math.floor(r() * 5)}-0${1 + Math.floor(r() * 9)}-1${Math.floor(r() * 9)}`, 1990 + Math.floor(r() * 35), 105, i % 50 === 0 ? 'Energy 8' : '', `bu${i}`, 0, ts, ts],
    );
  }
  for (let p = 1; p <= 200; p++) {
    db.run('INSERT INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, UUID, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)', [`bp${p}`, p, `Playlist ${p}`, 0, 'root', `bp${p}`, ts, ts]);
    for (let n = 1; n <= 100; n++) db.run('INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo, UUID, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', [`bsp${p}-${n}`, `bp${p}`, `b${1 + Math.floor(r() * N)}`, n, `bsp${p}-${n}`, ts, ts]);
  }
  for (let h = 1; h <= 60; h++) {
    db.run('INSERT INTO djmdHistory (ID, Seq, Name, Attribute, ParentID, DateCreated, UUID, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [`bh${h}`, h, `HISTORY ${h}`, 0, 'root', `2024-${String(1 + (h % 12)).padStart(2, '0')}-${String(1 + (h % 28)).padStart(2, '0')}`, `bh${h}`, ts, ts]);
    for (let n = 1; n <= 30; n++) db.run('INSERT INTO djmdSongHistory (ID, HistoryID, ContentID, TrackNo, UUID, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', [`bsh${h}-${n}`, `bh${h}`, `b${1 + Math.floor(r() * N)}`, n, `bsh${h}-${n}`, ts, ts]);
  }
  db.exec('COMMIT');
  const image = db.export();
  db.close();
  const path = join(dir, 'master.db');
  writeFileSync(path, encryptDatabase(image, dec.salt, { fileFormat: dec.fileFormat }));
  return path;
}

// ------------------------------------------------------------ run

const dir = mkdtempSync(join(tmpdir(), 'rbc-bench-'));
const calib0 = calibrate();
const tBuild = performance.now();
const dbPath = await buildLibrary(dir);
const buildMs = performance.now() - tBuild;
const raw = readFileSync(dbPath);

const metrics = {};
// Each metric keeps its best value over all rounds: background noise
// only ever makes things slower, so the minimum is the most stable estimate.
const record = (name, ms, note) => {
  const prev = metrics[name];
  if (!prev || ms < prev.ms) metrics[name] = { ms: Math.round(ms * 100) / 100, note };
};
const ROUNDS = Number(opt('--rounds', 3));
const cacheDir = join(dir, 'cache');

decryptDatabase(raw, null); // derive and cache the key once (PBKDF2 is fixed cost)
let lib;
let heapMb = Infinity;
for (let round = 0; round < ROUNDS; round++) {
  record('decrypt', best(await time(() => decryptDatabase(raw, null))), `unlock ${(raw.length / 1e6).toFixed(1)} MB master.db (key cached)`);
  const openTimes = await time(async () => {
    lib?.close();
    lib = await RekordboxLibrary.openFile(dbPath);
  }, 3);
  record('open', median(openTimes), `decrypt + load + index ${lib.size} tracks`);
  global.gc?.();
  const mem = process.memoryUsage();
  heapMb = Math.min(heapMb, (mem.heapUsed + mem.external) / 1e6);

  record('refresh_noop', best(await time(() => lib.refresh(), 20)), 'refresh when nothing changed');
  record(
    'refresh_saved',
    median(
      await time(async (i) => {
        utimesSync(dbPath, new Date(), new Date(Date.now() + (round * 10 + i + 1) * 1000));
        if (!(await lib.refresh())) throw new Error('refresh did not reload');
      }, 3),
    ),
    'refresh after Rekordbox saves (unchanged tracks reused)',
  );
  {
    // Build the cache for the current file (written in the background), then wait for it.
    (await RekordboxLibrary.openFile(dbPath, undefined, { cacheDir })).close();
    for (let i = 0; i < 100; i++) {
      const s = await readSnapshotCache(cacheDir, dbPath, await fileStamp(dbPath));
      if (s) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  record('open_cached', median(await time(async () => {
    const cached = await RekordboxLibrary.openFile(dbPath, undefined, { cacheDir });
    if (cached.lastLoad?.mode !== 'cache') throw new Error(`expected a cache hit, got ${cached.lastLoad?.mode}`);
    cached.close();
  }, 5)), 'reopen an unchanged library from the snapshot cache');
  {
    // How long the caller's thread is blocked while a worker opens the library (best of 3).
    const gaps = [];
    for (let i = 0; i < 3; i++) {
      global.gc?.();
      let maxGap = 0;
      let last = performance.now();
      const tick = setInterval(() => {
        const now = performance.now();
        maxGap = Math.max(maxGap, now - last);
        last = now;
      }, 1);
      const w = await RekordboxLibrary.openFile(dbPath, undefined, { worker: true });
      clearInterval(tick);
      if (!w.lastLoad?.inWorker) throw new Error('worker did not run');
      w.close();
      gaps.push(maxGap);
    }
    record('open_worker_block', best(gaps), 'longest stall of the main thread while a worker opens the library');
  }

  const queries = ['glue', 'night shine', 'artist 42', 'deep house', 'velvet extended', 'acid', 'zzz nothing', 'echo - neon'];
  record('search_text_p95', p95(await time((i) => lib.search({ text: queries[i % queries.length], limit: 50 }), 80)), 'free-text search');
  const typos = ['glu velvt', 'nigth', 'artsit 42', 'deep huose', 'velvett extendd', 'acdi', 'ehco - neno'];
  record('search_typo_p95', p95(await time((i) => lib.search({ text: typos[i % typos.length], limit: 50 }), 70)), 'free-text search with typos');
  record('search_filters_p95', p95(await time((i) => lib.search({ bpmMin: 120 + (i % 5), bpmMax: 126, compatibleWithKey: '8A', minRating: 2, genre: 'house', limit: 50 }), 80)), 'BPM + key + rating + genre filter');
  const ids = lib.allTracks().filter((t) => !t.isSample).map((t) => t.id);
  record('suggest_next_p95', p95(await time((i) => lib.suggestNext(ids[(i * 7919) % ids.length], { limit: 20 }), 40)), 'what to play next');
  record('playlist_tracks', best(await time((i) => lib.playlistTracks(`bp${1 + i}`), 20)), 'open a 100-track playlist');
  record('history_tracks', best(await time((i) => lib.historyTracks(`bh${1 + i}`), 20)), 'open a gig from history');
  const sessions = lib.histories().map((session) => ({ session, tracks: lib.historyTracks(session.id) }));
  record('dj_brain', best(await time(() => new DjBrain(lib.allTracks(), sessions), 5)), 'energy + gig model (built once per library load)');
  const brain = DjBrain.for(lib);
  record('plan_set_60min', best(await time((i) => planSet(brain, { pool: lib.allTracks(), seed: lib.track(ids[i * 101]), durationMin: 60, shape: 'journey' }), 3)), 'beam-search a 60-minute set');
  record('find_duplicates', best(await time(() => findDuplicates(lib.allTracks()), 3)), 'duplicate scan');
  record('smart_crates', best(await time(() => smartCrates(brain, { today: '2025-01-01' }), 3)), 'auto crates');
  record('export_xml_all', best(await time(() => exportRekordboxXml(lib), 3)), 'Rekordbox XML export of everything');
  const editor = new LibraryEditor(lib.location, { dir: join(dir, 'companion'), isRunning: async () => false });
  record('edit_preview', best(await time(() => editor.preview([{ op: 'setRating', trackIds: ids.slice(0, 500), rating: 4 }]), 3)), 'preview rating 500 tracks');
}

const calib = (calib0 + calibrate()) / 2;
lib.close();
rmSync(dir, { recursive: true, force: true });

// ------------------------------------------------------------ report + gate

const result = {
  tracks: N,
  node: process.versions.node,
  platform: `${process.platform}-${process.arch}`,
  calibrationMs: Math.round(calib * 100) / 100,
  buildMs: Math.round(buildMs),
  heapMb: Math.round(heapMb),
  metrics: Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, { ...v, units: Math.round((v.ms / calib) * 1000) / 1000 }])),
};

let baseline = null;
try {
  baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
} catch {
  // first run
}

const rows = [];
const regressions = [];
// Ignore tiny absolute changes: sub-5 ms jitter is noise, not a regression.
const MIN_DELTA_MS = 5;
for (const [name, m] of Object.entries(result.metrics)) {
  const b = baseline?.tracks === N ? baseline.metrics[name] : undefined;
  let status = 'new';
  let change = '';
  if (b) {
    const ratio = m.units / b.units;
    const expectedMs = b.units * calib;
    change = `${ratio >= 1 ? '+' : ''}${Math.round((ratio - 1) * 100)}%`;
    if (ratio > 1 + TOLERANCE && m.ms - expectedMs > MIN_DELTA_MS) {
      status = 'SLOWER';
      regressions.push(`${name}: ${m.ms} ms vs ~${expectedMs.toFixed(1)} ms expected (${change})`);
    } else status = ratio < 1 - TOLERANCE / 2 ? 'faster' : 'ok';
  }
  rows.push(`| ${name} | ${m.ms} | ${change || '–'} | ${status} | ${m.note} |`);
}
if (baseline?.tracks === N && baseline.heapMb && result.heapMb > baseline.heapMb * 1.3 && result.heapMb - baseline.heapMb > 20) {
  regressions.push(`memory: ${result.heapMb} MB memory after load vs ${baseline.heapMb} MB baseline`);
}

const table = [
  `### Rekordbox Companion benchmarks (${N.toLocaleString('en-US')} tracks)`,
  '',
  `Node ${result.node} on ${result.platform}; CPU calibration ${result.calibrationMs} ms; JS + WASM memory after load ${result.heapMb} MB; tolerance ${Math.round(TOLERANCE * 100)}%.`,
  '',
  '| metric | ms | vs baseline | status | what |',
  '|---|---:|---:|---|---|',
  ...rows,
  '',
  regressions.length ? `**${regressions.length} regression(s):**\n${regressions.map((r) => `- ${r}`).join('\n')}` : 'No regressions.',
].join('\n');

console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table + '\n');
writeFileSync(RESULTS, JSON.stringify(result, null, 2) + '\n');

if (flag('--update')) {
  writeFileSync(BASELINE, JSON.stringify(result, null, 2) + '\n');
  console.log(`\nBaseline written to ${BASELINE}`);
} else if (regressions.length && !flag('--no-fail')) {
  console.error('\nPerformance regression. If this is expected, refresh the baseline with: npm run bench -- --update');
  process.exit(1);
}

// Renders the demo GIFs and videos in docs/demo/ from the encrypted sample library.
// No real music library and no screen recording: every frame is drawn by the real code.
// Usage: npm run build && node scripts/make-demo.mjs        (needs Chrome and ffmpeg)
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'docs', 'demo');
const work = mkdtempSync(join(tmpdir(), 'rbc-demo-'));
const chrome = process.env.CHROME ?? 'google-chrome';
const fixture = join(root, 'packages/core/test/fixtures/small');
mkdirSync(out, { recursive: true });

const BG = '#1f1e1d';
const FONT = `-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif`;

function shoot(html, png, w, h) {
  const file = png.replace(/\.png$/, '.html');
  writeFileSync(file, html);
  execFileSync(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--window-size=${w},${h}`,
    '--force-device-scale-factor=1', '--virtual-time-budget=2000', `--screenshot=${png}`, `file://${file}`], { stdio: 'ignore' });
}

/** Turns numbered PNG frames (each shown `secs`) into a looping GIF and an MP4. */
function encode(dir, name, secs) {
  const list = join(dir, 'frames.txt');
  const files = readFileSync(join(dir, 'order.txt'), 'utf8').trim().split('\n');
  writeFileSync(list, files.map((f) => `file '${join(dir, f)}'\nduration ${secs}`).join('\n') + `\nfile '${join(dir, files.at(-1))}'\n`);
  const ff = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-vf', 'fps=10,format=yuv420p,pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-crf', '20', '-movflags', '+faststart', join(out, `${name}.mp4`)]);
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-vf', 'fps=10,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', '-loop', '0', join(out, `${name}.gif`)]);
}

const caption = (text, sub = '') => `<div style="font:600 22px ${FONT};color:#faf9f5;padding:22px 28px 6px">${text}</div>
  <div style="font:15px ${FONT};color:#b9b5ac;padding:0 28px 16px;min-height:18px">${sub}</div>`;

// ------------------------------------------------------------ 1. Claude panel
{
  const prev = join(work, 'panel');
  execFileSync(process.execPath, [join(root, 'scripts/preview-panel.mjs'), prev], { stdio: 'ignore', env: { ...process.env, CHROME: chrome } });
  const steps = [
    ['setup', 'Install, then ask: “Check my Rekordbox setup”', 'It finds your library by itself'],
    ['overview', '“What’s in my library?”', 'A dashboard right in the chat'],
    ['set', '“Build me a 60-minute warm-up and save it”', 'Energy curve, harmonic mixes, drag to reorder'],
    ['transitions', '“How should I mix these two?”', 'Where to start, where to cue, how many bars'],
    ['changes', '“Make a playlist called Sunday Sunset and rate them 4 stars”', 'You see every change first. Nothing is written yet'],
    ['applied', 'Apply', 'Backed up first, and one click to undo'],
  ];
  const dir = join(work, 'panel-frames');
  mkdirSync(dir);
  const order = [];
  steps.forEach(([view, title, sub], i) => {
    const img = `file://${join(prev, `${view}-dark.png`)}`;
    const png = join(dir, `${String(i).padStart(2, '0')}.png`);
    shoot(`<!doctype html><body style="margin:0;background:${BG};width:720px;height:820px;overflow:hidden">
      ${caption(title, sub)}
      <div style="margin:0 40px;border-radius:14px;overflow:hidden;height:680px;box-shadow:0 0 0 1px #3a3936"><img src="${img}" style="display:block;width:640px"></div>
    </body>`, png, 720, 820);
    order.push(png.split('/').pop());
  });
  writeFileSync(join(dir, 'order.txt'), order.join('\n'));
  encode(dir, 'claude-panel', 3);
}

// ------------------------------------------------------------- 2. Stream Deck
{
  const bundle = join(work, 'deck-frames.mjs');
  await build({
    entryPoints: [join(root, 'scripts/demo/deck-frames.ts')], bundle: true, format: 'esm', platform: 'node', target: 'node20',
    outfile: bundle, banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, logLevel: 'error',
  });
  const wasm = join(dirname(fileURLToPath(import.meta.resolve('@sqlite.org/sqlite-wasm/package.json'))), 'dist', 'sqlite3.wasm');
  writeFileSync(join(work, 'sqlite3.wasm'), readFileSync(wasm));
  const data = JSON.parse(execFileSync(process.execPath, [bundle, fixture], { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, HOME: work, APPDATA: work } }).toString());
  const dir = join(work, 'deck-frames');
  mkdirSync(dir);
  const order = [];
  data.frames.forEach((f, i) => {
    const keys = f.keys.map((src) => `<img src="${src}" style="width:120px;height:120px;border-radius:14px;display:block">`).join('');
    const png = join(dir, `${String(i).padStart(2, '0')}.png`);
    shoot(`<!doctype html><body style="margin:0;background:${BG};width:760px;height:440px;overflow:hidden">
      ${caption(f.caption, 'Sample library · keys drawn by the plugin itself')}
      <div style="margin:4px auto 0;width:664px;padding:22px;border-radius:26px;background:#0b0b0d;box-shadow:inset 0 0 0 2px #2b2b30;display:grid;grid-template-columns:repeat(5,120px);gap:16px">${keys}</div>
    </body>`, png, 760, 440);
    order.push(png.split('/').pop());
  });
  writeFileSync(join(dir, 'order.txt'), order.join('\n'));
  encode(dir, 'streamdeck', 1.6);
}

rmSync(work, { recursive: true, force: true });
console.log('demo files in', out);

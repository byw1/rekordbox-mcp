// Renders docs/demo/hero.gif and hero.mp4, the animation at the top of the README.
// The panels and keys are the real ones, showing the sample library; only the chat around them is drawn here.
// Usage: npm run build && npm run demo:hero      (needs Playwright with Chromium, and ffmpeg)
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(root, 'docs', 'demo');
const keep = process.env.PREVIEWS; // reuse panels from an earlier preview-panel run while tweaking
const work = mkdtempSync(join(tmpdir(), 'rbc-hero-'));
const prev = keep ?? join(work, 'panel');
const FPS = 12;
const SECS = 17;
const W = 1040;
const H = 620;

if (!keep || !existsSync(join(prev, 'set-dark.html'))) {
  execFileSync(process.execPath, [join(root, 'scripts/preview-panel.mjs'), prev], { stdio: 'ignore', env: { ...process.env, CHROME: process.env.CHROME ?? chromium.executablePath() } });
}
const bundle = join(work, 'deck.mjs');
await build({
  entryPoints: [join(root, 'scripts/demo/deck-frames.ts')], bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: bundle,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, logLevel: 'error',
});
copyFileSync(join(dirname(fileURLToPath(import.meta.resolve('@sqlite.org/sqlite-wasm/package.json'))), 'dist', 'sqlite3.wasm'), join(work, 'sqlite3.wasm'));
const deck = JSON.parse(execFileSync(process.execPath, [bundle, join(root, 'packages/core/test/fixtures/small')], { maxBuffer: 64 << 20, env: { ...process.env, HOME: work, APPDATA: work } }).toString()).frames;

const turns = [
  { at: 0.2, ask: 'What mixes well after Glue?', view: 'tracks' },
  { at: 4.8, ask: 'Build me a 60-minute warm-up and save it', view: 'set' },
  { at: 10.4, ask: 'Make a Sunday Sunset playlist and tidy my names, ratings and tags', view: 'changes', then: { at: 14.2, view: 'applied' } },
];
const frame = (v) => `<iframe id="v-${v}" src="file://${prev}/${v}-dark.html"></iframe>`;
const page = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#1a1a18;font:16px/1.4 Inter,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:#f3f1ea}
#chat{position:absolute;left:24px;top:24px;width:676px;height:${H - 48}px;border-radius:18px;background:#262624;overflow:hidden;border:1px solid #3a3936}
#ask{position:absolute;right:20px;top:18px;padding:11px 17px;border-radius:16px;background:#3a3936;font-size:18px;min-height:47px}
#views{position:absolute;left:18px;top:84px;width:640px;height:${H - 132}px;overflow:hidden}
iframe{position:absolute;inset:0;width:640px;height:900px;border:0;opacity:0}
#side{position:absolute;left:724px;top:24px;width:292px;height:${H - 48}px;display:flex;flex-direction:column;justify-content:center;gap:14px}
#deck{padding:18px;border-radius:22px;background:#0b0b0d;border:2px solid #2b2b30;display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
#deck img{width:100%;display:block;border-radius:12px}#label{color:#a7a39a;font-size:15px;text-align:center}
</style><div id="chat"><div id="ask"></div><div id="views">${['tracks', 'set', 'changes', 'applied'].map(frame).join('')}</div></div>
<div id="side"><div id="deck"></div><div id="label">Your Stream Deck follows along</div></div>
<script>
const turns=${JSON.stringify(turns)}, deck=${JSON.stringify(deck.map((f) => f.keys.slice(0, 6)))};
const box=document.getElementById('deck');box.innerHTML=deck[0].map(()=>'<img>').join('');
const ease=(x)=>{x=Math.max(0,Math.min(1,x));return 1-(1-x)**3};
window.seek=(t)=>{
  const turn=turns.filter((x)=>t>=x.at).pop()||turns[0];
  const typed=Math.max(0,Math.floor((t-turn.at)*34));
  const ask=document.getElementById('ask');ask.textContent=turn.ask.slice(0,typed);ask.style.visibility=typed?'visible':'hidden';
  const shown=turn.at+turn.ask.length/34+.3;
  for(const f of document.querySelectorAll('iframe'))f.style.opacity=0;
  const second=turn.then&&t>=turn.then.at;
  const f=document.getElementById('v-'+(second?turn.then.view:turn.view));
  const p=ease((t-(second?turn.then.at:shown))/.35);
  f.style.opacity=second?1:p;f.style.transform='translateY('+(second?0:(1-p)*16)+'px)';
  const n=Math.min(deck.length-1,Math.max(0,Math.floor((t-6.8)/1.5)+1));
  [...box.children].forEach((img,i)=>{if(img.src!==deck[t<6.8?0:n][i])img.src=deck[t<6.8?0:n][i]});
};
</script>`;
writeFileSync(join(work, 'hero.html'), page);

const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
const tab = await browser.newPage({ viewport: { width: W, height: H } });
await tab.goto(`file://${join(work, 'hero.html')}`);
await tab.waitForTimeout(3000); // the panels draw themselves
const frames = join(work, 'frames');
mkdirSync(frames);
for (let i = 0; i < SECS * FPS; i++) {
  await tab.evaluate((t) => window.seek(t), (i / FPS + 3) % SECS); // start on a full panel: it is the still people see first
  await tab.screenshot({ path: join(frames, `${String(i).padStart(4, '0')}.png`) });
}
await browser.close();
const ff = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(frames, '%04d.png'), ...args], { stdio: 'inherit' });
ff(['-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, 'hero.mp4')]);
ff(['-vf', 'split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', '-loop', '0', join(out, 'hero.gif')]);
rmSync(work, { recursive: true, force: true });
console.log(`docs/demo/hero.gif: ${Math.round(readFileSync(join(out, 'hero.gif')).length / 1024)} KB`);

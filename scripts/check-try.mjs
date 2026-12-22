#!/usr/bin/env node
/**
 * Opens the live demo in headless Chromium and uses it like a visitor: asks
 * questions, applies and undoes a change inside the panel, and fails on any
 * page error. Needs Playwright (not a dependency: `npm install --no-save playwright`).
 *
 *   node scripts/check-try.mjs [screenshotDir]
 */
import { createReadStream, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { buildTry } from '../web/try/build.mjs';

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const { chromium } = createRequire(import.meta.url)('playwright');

const site = mkdtempSync(join(tmpdir(), 'rbc-try-'));
await buildTry(join(site, 'try'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png' };
const web = createServer((req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (p.endsWith('/')) p += 'index.html';
  const file = p.startsWith('/img/') ? join('docs', p) : join(site, p);
  if (!existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${web.address().port}/try/`;

const browser = await chromium.launch();
const problems = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) problems.push(name);
};

async function visit(options, path = '') {
  const page = await browser.newPage(options);
  page.on('pageerror', (e) => check(`no page errors: ${e.message}`, false));
  page.on('console', (m) => m.type() === 'error' && check(`no console errors: ${m.text()}`, false));
  page.on('request', (r) => !r.url().startsWith(url.replace('/try/', '')) && !/^(data|blob|about):/.test(r.url()) && check(`stays on this site: ${r.url()}`, false));
  const t0 = Date.now();
  await page.goto(url + path);
  await page.waitForSelector('html[data-ready=true]', { timeout: 30_000 });
  return { page, ms: Date.now() - t0 };
}

/** Asks a question and returns the finished answer. */
async function ask(page, question) {
  await page.fill('#q', question);
  await page.press('#q', 'Enter');
  const turn = page.locator('.turn').last();
  await turn.locator('.chips').waitFor({ timeout: 20_000 });
  return { turn, panel: turn.frameLocator('iframe').locator('#root'), used: (await turn.locator('.used summary').textContent().catch(() => '')) ?? '' };
}

const shot = async (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });

const { page, ms } = await visit({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
check('demo library is ready', true, `${ms} ms`);
await shot(page, 'start');

for (const [question, tool, expected] of [
  ['What mixes after the last track I played?', 'suggest_next_tracks', /BPM/i],
  ['Build me a 60-minute warm-up set', 'build_set', /Warm-up/],
  ['Plan the transitions and explain why they work', 'plan_transitions', /./],
  ['Review my last gig', 'gig_insights', /smooth/],
  ['How have my sets changed over time?', 'set_history', null],
  ['Dark techno 128-134, never played out', 'find_tracks', /techno/i],
  ['What sounds like this?', 'similar_tracks', /Sounds like/],
  ['Show me forgotten tracks', 'smart_crates', /crate|cuts/i],
  ['Give me an overview', 'library_overview', /401/],
  ['Find duplicates and missing files', 'library_health', null],
]) {
  const a = await ask(page, question);
  const text = expected ? await a.panel.innerText() : await a.turn.locator('.say').innerText();
  check(question, a.used.includes(tool) && (expected ?? /\w/).test(text) && !/^\{/.test(text), a.used);
  await shot(page, tool);
}

const made = await ask(page, 'Make a playlist called Sunday Sunset with four deep house tracks');
check('previews a new playlist', /Sunday Sunset/.test(await made.panel.innerText()), made.used);
await shot(page, 'edit_library');
await made.panel.locator('button.primary').first().click();
// The preview already says "you can undo", so wait for the button that only shows once it is applied.
await made.panel
  .getByRole('button', { name: 'Undo', exact: true })
  .waitFor({ timeout: 15_000 })
  .catch(async (e) => {
    throw new Error(`The change was not applied. The panel says:\n${await made.panel.innerText()}`, { cause: e });
  });
await shot(page, 'applied');
const shown = await ask(page, 'Show me the Sunday Sunset playlist');
check('the playlist is in the library', shown.used.includes('get_playlist') && /Sunday Sunset/.test(await shown.panel.innerText()), shown.used);
const undone = await ask(page, 'Undo that');
check('undo works', undone.used.includes('undo_library_edit') && /reverted/i.test(await undone.panel.innerText()));
await shot(page, 'undone');
const merged = await ask(page, 'Merge the duplicates');
check('previews merging duplicates', merged.used.includes('edit_library') && (await merged.panel.locator('button.primary').count()) > 0);
await shot(page, 'merged');
await page.close();

const phone = await visit({ viewport: { width: 375, height: 740 }, deviceScaleFactor: shots ? 2 : 1, isMobile: true, hasTouch: true }, '?q=Review+my+last+gig');
await phone.page.locator('.turn .chips').waitFor({ timeout: 20_000 });
check('a shared link asks its question', (await phone.page.locator('.me').textContent()) === 'Review my last gig');
check('fits a phone', await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
await shot(phone.page, 'phone');

await browser.close();
web.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s) with the live demo.`);
  process.exit(1);
}
console.log('\nThe live demo works.');

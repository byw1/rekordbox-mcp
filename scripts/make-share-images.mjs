#!/usr/bin/env node
/**
 * Renders the shareable cards (DJ Wrapped, health score, set page) to
 * docs/img from a made-up sample library, for the README, website and posts.
 * Never uses a real library.
 *
 *   npm run build && npm run share-images      (needs Chrome; set CHROME to its path)
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../packages/core/dist/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'docs', 'img');
const tmp = mkdtempSync(join(tmpdir(), 'rbc-share-'));
mkdirSync(out, { recursive: true });

// A small collection, so favourites come up often enough to look like a DJ's real year.
const template = readFileSync(join(root, 'packages/core/test/fixtures/small/master.db'));
const { bytes } = await core.buildSampleLibrary(template, { tracks: 320, gigs: 25, seed: 11 });
writeFileSync(join(tmp, 'master.db'), bytes);
const lib = await core.RekordboxLibrary.openFile(join(tmp, 'master.db'));
const brain = core.DjBrain.for(lib);
const djName = 'DJ Sample';

const shoot = (name, html, width, height, scale = 1) => {
  const file = join(tmp, `${name}.html`);
  writeFileSync(file, html);
  execFileSync(process.env.CHROME ?? 'google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--force-device-scale-factor=${scale}`, `--window-size=${width},${height}`, `--screenshot=${join(out, `${name}.png`)}`, `file://${file}`], { stdio: 'ignore' });
};
const bare = (svg) => `<!doctype html><meta charset="utf-8"><style>body{margin:0}svg{display:block}</style>${svg}`;

// DJ Wrapped: the summary, and a strip with four of the cards
const cards = core.wrappedCards(core.djWrapped(brain, 2026), { djName });
const pick = (id) => cards.find((c) => c.id.endsWith(id)).svg;
shoot('dj-wrapped', bare(pick('summary')), core.CARD_W, core.CARD_H);
shoot('dj-wrapped-cards', `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#111113;display:flex;gap:20px;padding:20px;box-sizing:border-box}svg{width:285px;height:auto;border-radius:14px}</style>${['hours', 'top-tracks', 'key-wheel', 'personality'].map(pick).join('')}`, 1240, 396, 2);

// Health score: the sample library today, against an invented messier start
const h = await core.libraryHealthScore(lib, { checkFiles: false });
const mess = { duplicates: 44, cues: 38, genres: 30, analysed: 26, spelling: 60 };
const before = { at: '2026-11-02T10:00:00Z', tracks: h.tracks, parts: h.parts.map((p) => ({ id: p.id, score: Math.max(0, p.score - (mess[p.id] ?? 0)) })) };
shoot('health-score', bare(core.healthCard(h, core.compareHealth(before, h), { djName }).svg), core.CARD_W, core.CARD_H);

// Set page, as visitors see it
const gig = brain.findSession('last');
const list = core.buildTracklist(gig.tracks, { recordingSec: 5400, hide: [4] });
const page = core.renderSetPage({
  title: 'Late at the Basement', djName, venue: 'Basement', date: gig.session.date, link: 'https://youtu.be/example', list, lengthSec: 5400,
  description: 'Slow start, long blends, and a techno finish.',
  tracks: gig.tracks.map((t) => ({ bpm: t.bpm, camelot: t.camelot, energy: brain.energy(t).level })),
});
shoot('set-page', page.replace("location.protocol==='file:'", 'false'), 900, 1100);
console.log('images in', out);

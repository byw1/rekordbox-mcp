/**
 * Builds the Stream Deck demo frames from the encrypted sample library:
 * a planned set played through track by track, as the keys would show it.
 * Bundled and run by scripts/make-demo.mjs; prints JSON to stdout.
 */
import { DjBrain, planSet, RekordboxLibrary, toPublic } from '@rekordbox-companion/core';
import { clock, pickMix } from '../../packages/streamdeck/src/companion.js';
import { renderKey, renderWheel, type KeyFace } from '../../packages/streamdeck/src/render.js';

const lib = await RekordboxLibrary.open({ path: process.argv[2] });
const brain = DjBrain.for(lib);
const plan = planSet(brain, { pool: lib.allTracks(), length: 9, shape: 'warmup' });
const set = plan.steps.map((s) => toPublic(s.track));
const bpm = (b: number): string => (b ? String(Math.round(b)) : '–');
const face = (label: string, t: (typeof set)[number], extra: Partial<KeyFace> = {}): string =>
  renderKey({ label, big: bpm(t.bpm), camelot: t.camelot, title: t.title, sub: t.artist, ...extra });

const frames = [];
let harmonic = 0;
for (let i = 0; i < set.length - 1; i++) {
  const now = set[i]!;
  const next = set[i + 1]!;
  const km = plan.steps[i]!.transition?.keyMove;
  if (i > 0 && km && km !== 'clash') harmonic++;
  // Show three different picks, so each mode's key shows something new.
  const shown = new Set(set.slice(0, i + 1).map((t) => t.id));
  const pick = (mode: 'best' | 'up' | 'same', badge: string): string => {
    const t = pickMix(lib, now.id, mode, { limit: 1, excludeIds: [...shown] })[0]?.track;
    if (t) shown.add(t.id);
    return t ? face('Mix', toPublic(t as never), { badge }) : renderKey({ label: 'Mix', badge, title: 'No match', muted: true });
  };
  const played = set.slice(0, i + 1);
  const avg = played.reduce((s, t) => s + t.bpm, 0) / played.length;
  const minsLeft = Math.round(set.slice(i + 1).reduce((s, t) => s + t.durationSec * 0.7, 0) / 60);
  frames.push({
    caption: i === 0 ? 'You play the first track of the set you built in Claude' : `Track ${i + 1}: every key follows along`,
    keys: [
      face('Last played', now),
      face(`Next · ${i + 2}/${set.length}`, next, { progress: (i + 2) / set.length }),
      renderKey({ label: 'Set', big: `${i + 1}/${set.length}`, title: 'Friday warm-up', sub: `${minsLeft} min left`, progress: (i + 1) / set.length }),
      renderWheel(now.camelot ?? null, 'Key now'),
      renderKey({ label: 'Set time', big: clock((i * 4 + 3) * 60_000), title: `${minsLeft} min of set left` }),
      pick('best', 'Best'),
      pick('up', 'Up ↑'),
      pick('same', 'Same key'),
      renderKey({ label: 'Played', big: String(i + 1), title: `${Math.round(played.length * 4.5)} min`, sub: 'Friday warm-up' }),
      renderKey({ label: 'In key', big: i ? `${Math.round((harmonic / i) * 100)}%` : '–', title: 'harmonic mixes', sub: `avg ${Math.round(avg)} BPM` }),
    ],
  });
}
lib.close();
process.stdout.write(JSON.stringify({ set: set.map((t) => `${t.artist} – ${t.title}`), frames }));

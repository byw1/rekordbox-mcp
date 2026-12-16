import { describe, expect, it } from 'vitest';
import { DjBrain, explainMix, findPath, findVenue, keySteps, parseKey, planSet, VENUES, type Track } from '../src/index.js';

let n = 0;
function tr(p: Partial<Track> & { key?: string }): Track {
  const id = p.id ?? `j${++n}`;
  const key = p.key ?? '8A';
  const k = parseKey(key);
  return {
    id, title: p.title ?? `Track ${id}`, artist: p.artist ?? `Artist ${id}`, album: '', genre: p.genre ?? 'House', label: '', remixer: '',
    key, camelot: k ? `${k.number}${k.letter}` : null, bpm: p.bpm ?? 124, durationSec: p.durationSec ?? 360, rating: p.rating ?? 3, color: null,
    comment: p.comment ?? '', year: null, dateAdded: '2024-01-01', playCount: p.playCount ?? 0, path: `/m/${id}.mp3`, fileType: 'mp3',
    bitrate: 320, myTags: p.myTags ?? [], analysed: true, isSample: false, source: 'local', anlzPath: null, _key: k, _text: '', _smart: {} as Track['_smart'],
  };
}

describe('keySteps', () => {
  it('counts moves around the Camelot wheel', () => {
    expect(keySteps(parseKey('8A'), parseKey('8A'))).toBe(0);
    expect(keySteps(parseKey('8A'), parseKey('9A'))).toBe(1);
    expect(keySteps(parseKey('8A'), parseKey('8B'))).toBe(1);
    expect(keySteps(parseKey('12A'), parseKey('2A'))).toBe(2);
    expect(keySteps(parseKey('8A'), parseKey('2B'))).toBe(7);
    expect(keySteps(null, parseKey('2B'))).toBeNull();
  });
});

describe('findPath', () => {
  // A ladder of keys 8A → 9A → 10A → 11A at rising tempo, plus noise.
  const from = tr({ id: 'from', key: '8A', bpm: 122 });
  const to = tr({ id: 'to', key: '11A', bpm: 128 });
  const s1 = tr({ id: 's1', key: '9A', bpm: 124 });
  const s2 = tr({ id: 's2', key: '10A', bpm: 126 });
  const noise = [tr({ key: '3B', bpm: 124 }), tr({ key: '5A', bpm: 140 }), tr({ key: '9A', bpm: 90 })];
  const pool = [from, to, s1, s2, ...noise];
  const brain = new DjBrain(pool, []);

  it('walks the keys toward a request that clashes with what is playing', () => {
    const routes = findPath(brain, from, to, { pool });
    expect(routes.length).toBeGreaterThan(0);
    expect(routes[0]!.tracks.map((t) => t.id)).toEqual(['from', 's1', 's2', 'to']);
    expect(routes[0]!.transitions.every((t) => t.keyMove !== 'clash')).toBe(true);
    expect(routes[0]!.smoothness).toBeGreaterThan(50);
  });

  it('respects an exact number of steps, or says there is none', () => {
    expect(findPath(brain, from, to, { pool, steps: 2 })[0]!.tracks).toHaveLength(4);
    expect(findPath(brain, from, to, { pool, steps: 1 })[0]!.transitions.every((t) => t.keyMove !== 'clash')).toBe(true);
    expect(findPath(brain, from, to, { pool, steps: 0 })).toEqual([]);
  });

  it('falls back to a short route with a warning when nothing is clean', () => {
    const far = tr({ id: 'far', key: '2B', bpm: 124 });
    const p = [from, far, tr({ id: 'mid', key: '8A', bpm: 124 })];
    const routes = findPath(new DjBrain(p, []), from, far, { pool: p });
    expect(routes).toHaveLength(1);
    expect(routes[0]!.warnings[0]).toMatch(/clash/);
  });
});

describe('explainMix', () => {
  it('teaches the key, tempo, energy and phrasing of a mix', () => {
    const a = tr({ key: '8A', bpm: 124, genre: 'House' });
    const b = tr({ key: '9A', bpm: 128, genre: 'Techno' });
    const lessons = explainMix(new DjBrain([a, b], []), a, b);
    const topics = lessons.map((l) => l.topic);
    expect(topics).toEqual(expect.arrayContaining(['key', 'tempo', 'energy', 'phrasing', 'style']));
    expect(lessons.find((l) => l.topic === 'key')!.text).toMatch(/6 of their 7 notes/);
    expect(lessons.find((l) => l.topic === 'tempo')!.text).toMatch(/Master Tempo/);
  });
  it('explains half-time mixes', () => {
    const a = tr({ bpm: 174, genre: 'Drum & Bass' });
    const b = tr({ bpm: 87, genre: 'Drum & Bass' });
    expect(explainMix(new DjBrain([a, b], []), a, b).find((l) => l.topic === 'tempo')!.text).toMatch(/half the tempo/);
  });
});

describe('venues', () => {
  it('finds venues by id or by how people describe them', () => {
    expect(findVenue('wedding')?.id).toBe('wedding');
    expect(findVenue('My cousin\'s birthday party')?.id).toBe('wedding');
    expect(findVenue('opening slot')?.id).toBe('warmup');
    expect(findVenue('xyz')).toBeNull();
    expect(Object.keys(VENUES).length).toBeGreaterThanOrEqual(8);
  });
  it('familiarity favours crowd-pleasers', () => {
    const hits = Array.from({ length: 6 }, (_, i) => tr({ id: `hit${i}`, playCount: 40, rating: 5, key: '8A', bpm: 124 }));
    const deep = Array.from({ length: 6 }, (_, i) => tr({ id: `deep${i}`, playCount: 0, rating: 3, key: '8A', bpm: 124 }));
    const pool = [...deep, ...hits];
    const brain = new DjBrain(pool, []);
    const plan = planSet(brain, { pool, length: 4, shape: 'steady', familiarity: 1 });
    expect(plan.steps.filter((s) => s.track.id.startsWith('hit')).length).toBeGreaterThanOrEqual(3);
  });
});

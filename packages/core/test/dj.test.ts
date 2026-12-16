import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  artistKey,
  cleanupSuggestions,
  describeSet,
  DjBrain,
  estimateEnergy,
  findDuplicates,
  genreClass,
  gigInsights,
  matchedBpm,
  parseKey,
  planSet,
  planTransition,
  RekordboxLibrary,
  scoreTransition,
  smartCrates,
  targetEnergy,
  titleKey,
  type Track,
} from '../src/index.js';

let n = 0;
function tr(p: Partial<Track> & { key?: string }): Track {
  const id = p.id ?? String(++n);
  const key = p.key ?? '8A';
  const k = parseKey(key);
  return {
    id, title: p.title ?? `Track ${id}`, artist: p.artist ?? `Artist ${id}`, album: '', genre: p.genre ?? 'House', label: '', remixer: '',
    key, camelot: k ? `${k.number}${k.letter}` : null, bpm: p.bpm ?? 124, durationSec: p.durationSec ?? 360, rating: p.rating ?? 3, color: null,
    comment: p.comment ?? '', year: null, dateAdded: p.dateAdded ?? '2024-01-01', playCount: p.playCount ?? 0, path: p.path ?? `/m/${id}.mp3`, fileType: 'mp3',
    bitrate: p.bitrate ?? 320, myTags: p.myTags ?? [], analysed: true, isSample: false, anlzPath: null, _key: k, _text: '',
  };
}

const brainOf = (tracks: Track[], sessions: Array<{ date: string; ids: string[] }> = []) => {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  return new DjBrain(
    tracks,
    sessions.map((s, i) => ({ session: { id: `h${i}`, name: `HISTORY ${s.date}`, date: s.date, trackCount: s.ids.length }, tracks: s.ids.map((x) => byId.get(x)!) })),
  );
};

describe('energy', () => {
  it('prefers explicit energy tags and comments', () => {
    expect(estimateEnergy({ genre: 'House', bpm: 124, comment: '8A - Energy 7', myTags: [] })).toEqual({ level: 7, source: 'comment' });
    expect(estimateEnergy({ genre: 'House', bpm: 124, comment: '', myTags: ['Peak time'] }).level).toBeGreaterThan(8);
    expect(estimateEnergy({ genre: 'House', bpm: 124, comment: '', myTags: ['Warm up'] }).level).toBeLessThan(4);
  });
  it('estimates from genre and BPM', () => {
    const deep = estimateEnergy({ genre: 'Deep House', bpm: 120, comment: '', myTags: [] }).level;
    const techno = estimateEnergy({ genre: 'Techno', bpm: 135, comment: '', myTags: [] }).level;
    const dnb = estimateEnergy({ genre: 'Drum & Bass', bpm: 87, comment: '', myTags: [] }).level;
    expect(deep).toBeLessThan(techno);
    expect(dnb).toBeGreaterThanOrEqual(7);
    expect(genreClass('Tech-House')?.name).toBe('Tech House');
    expect(matchedBpm(174, 87)).toBe(174);
  });
  it('shapes go where they say', () => {
    expect(targetEnergy('warmup', 0)).toBeLessThan(targetEnergy('warmup', 1));
    expect(targetEnergy('closing', 0)).toBeGreaterThan(targetEnergy('closing', 1));
    expect(targetEnergy('journey', 0.75)).toBeGreaterThan(targetEnergy('journey', 1));
  });
});

describe('transitions and sets', () => {
  const lib = [
    tr({ id: 'a', key: '8A', bpm: 120, genre: 'Deep House' }),
    tr({ id: 'b', key: '9A', bpm: 122, genre: 'Deep House' }),
    tr({ id: 'c', key: '9A', bpm: 124, genre: 'House' }),
    tr({ id: 'd', key: '10A', bpm: 125, genre: 'Tech House' }),
    tr({ id: 'e', key: '10B', bpm: 127, genre: 'Tech House' }),
    tr({ id: 'f', key: '11B', bpm: 128, genre: 'Techno' }),
    tr({ id: 'g', key: '11B', bpm: 130, genre: 'Techno' }),
    tr({ id: 'h', key: '12B', bpm: 132, genre: 'Techno' }),
    tr({ id: 'x', key: '2A', bpm: 124, genre: 'House' }), // clash with 8A
    tr({ id: 'z', key: '8A', bpm: 170, genre: 'Drum & Bass' }),
  ];
  const brain = brainOf(lib, [{ date: '2024-06-01', ids: ['a', 'c', 'd'] }, { date: '2024-07-01', ids: ['a', 'c'] }]);

  it('scores harmonic mixes and rewards played-before pairs', () => {
    const a = lib[0]!;
    expect(scoreTransition(brain, a, lib[8]!)).toBeNull(); // clash
    expect(scoreTransition(brain, a, lib[9]!)).toBeNull(); // tempo
    const ac = scoreTransition(brain, a, lib[2]!)!;
    const ab = scoreTransition(brain, a, lib[1]!)!;
    expect(ac.playedBefore).toBe(2);
    expect(ac.reasons.join(' ')).toContain('played this mix');
    expect(ab.keyMove).toBe('adjacent');
  });

  it('plans a warm-up that builds energy', () => {
    const plan = planSet(brain, { pool: lib, length: 6, shape: 'warmup', energyStart: 4, energyEnd: 7 });
    expect(plan.steps.length).toBe(6);
    const e = plan.steps.map((s) => s.energy);
    expect(e[e.length - 1]!).toBeGreaterThan(e[0]!);
    expect(new Set(plan.steps.map((s) => s.track.id)).size).toBe(6);
    expect(plan.steps.some((s) => s.track.id === 'x')).toBe(false);
    expect(plan.fit).toBeGreaterThan(50);
  });

  it('respects seed, exclusions and duration', () => {
    const plan = planSet(brain, { pool: lib, seed: lib[1]!, durationMin: 12, excludeIds: new Set(['c']) });
    expect(plan.steps[0]!.track.id).toBe('b');
    expect(plan.steps.some((s) => s.track.id === 'c')).toBe(false);
    expect(plan.playMinutes).toBeGreaterThanOrEqual(8);
    expect(plan.steps.length).toBeLessThanOrEqual(4);
  });

  it('describes a hand-made order, including clashes', () => {
    const plan = describeSet(brain, [lib[0]!, lib[8]!]);
    expect(plan.steps[1]!.transition?.keyMove).toBe('clash');
    expect(plan.warnings.join(' ')).toContain('clashing');
  });

  it('plans phrase-aware transitions', () => {
    const a = tr({ id: 'pa', bpm: 120, durationSec: 300, key: '8A' });
    const b = tr({ id: 'pb', bpm: 123, durationSec: 300, key: '9A' });
    const p = planTransition(brain, a, b, {
      phrases: [
        { label: 'Intro', startBeat: 1, endBeat: 65, startMs: 0, endMs: 32000, fill: false },
        { label: 'Outro', startBeat: 537, endBeat: 601, startMs: 268000, endMs: 300000, fill: false },
      ],
    }, {
      beats: [{ beat: 1, bpm: 123, timeMs: 120 }],
      phrases: [
        { label: 'Intro', startBeat: 1, endBeat: 129, startMs: 120, endMs: 62500, fill: false },
        { label: 'Chorus', startBeat: 129, endBeat: 193, startMs: 62500, endMs: 93700, fill: false },
      ],
    });
    expect(p.mixOutAtMs).toBe(268000);
    expect(p.mixOutFrom).toContain('outro');
    expect(p.mixInAtMs).toBe(120);
    expect(p.blendBars).toBe(16);
    expect(p.pitchPct).toBeCloseTo(-2.4, 1);
    expect(p.difficulty).toBe('easy');
    expect(p.tips.join(' ')).toContain('1:03');
    const half = planTransition(brain, lib[0]!, tr({ bpm: 60, key: '8A' }));
    expect(half.halfDouble).toBe(true);
    expect(half.difficulty).toBe('hard');
  });
});

describe('history insights', () => {
  it('finds signature transitions, go-tos and unplayed gems', () => {
    const ts = ['1', '2', '3', '4', '5'].map((id) => tr({ id, rating: id === '5' ? 5 : 2 }));
    const brain = brainOf(ts, [
      { date: '2024-01-01', ids: ['1', '2', '3'] },
      { date: '2024-02-01', ids: ['1', '2', '4'] },
      { date: '2024-09-01', ids: ['3', '4'] },
    ]);
    const ins = gigInsights(brain, { today: '2024-10-01' });
    expect(ins.totalSessions).toBe(3);
    expect(ins.signatureTransitions[0]).toMatchObject({ times: 2 });
    expect(ins.signatureTransitions[0]!.from.id).toBe('1');
    expect(ins.goTo[0]!.sessions).toBe(2);
    expect(ins.restingFavourites.map((x) => x.track.id)).toEqual(expect.arrayContaining(['1', '2']));
    expect(ins.unplayedGems.map((t) => t.id)).toEqual(['5']);
    expect(ins.habits.length).toBeGreaterThan(1);
    expect(brain.recentlyPlayed(1)).toEqual(new Set(['3', '4']));
  });
});

describe('duplicates and cleanup', () => {
  it('normalises titles and artists', () => {
    expect(titleKey('Glue (Original Mix)')).toBe(titleKey('Glue'));
    expect(titleKey('Glue (Extended Mix)')).toBe('glue');
    expect(titleKey('Glue (Bicep Remix)')).not.toBe('glue');
    expect(titleKey('Glue feat. Someone')).toBe('glue');
    expect(artistKey('Bicep & Clara')).toBe(artistKey('Clara feat. Bicep'));
  });

  it('separates exact duplicates from versions and picks a keeper', () => {
    const ts = [
      tr({ id: 'd1', artist: 'Bicep', title: 'Glue', durationSec: 269, playCount: 1, bitrate: 192 }),
      tr({ id: 'd2', artist: 'Bicep', title: 'Glue (Original Mix)', durationSec: 270, playCount: 12 }),
      tr({ id: 'd3', artist: 'Bicep', title: 'Glue (Extended Mix)', durationSec: 420 }),
      tr({ id: 'd4', artist: 'Bicep', title: 'Glue (Hammer Remix)', durationSec: 400 }),
      tr({ id: 'p1', artist: 'X', title: 'Same file', path: '/a.mp3' }),
      tr({ id: 'p2', artist: 'X', title: 'Same file again', path: '/A.mp3' }),
    ];
    const d = findDuplicates(ts);
    const exact = d.filter((g) => g.kind === 'exact');
    expect(exact.map((g) => g.keepId)).toContain('d2');
    expect(exact).toHaveLength(2);
    expect(exact.find((g) => g.keepId === 'd2')!.tracks.map((t) => t.id).sort()).toEqual(['d1', 'd2']);
    expect(exact.some((g) => g.why.includes('Same file'))).toBe(true);
    const versions = d.find((g) => g.kind === 'versions')!;
    expect(versions.tracks.map((t) => t.id)).toContain('d3');
    expect(versions.tracks.map((t) => t.id)).not.toContain('d4');
  });

  it('suggests concrete cleanups', () => {
    const ts = [
      tr({ genre: 'Tech House' }), tr({ genre: 'Tech-House' }), tr({ genre: 'tech house' }),
      tr({ genre: 'Drum & Bass', bpm: 87 }),
      tr({ bitrate: 128, genre: 'House' }),
      tr({ genre: '', dateAdded: '2020-01-01', rating: 0 }),
    ];
    const c = cleanupSuggestions(ts, { today: '2024-06-01', inAnyPlaylist: () => false });
    const kinds = c.map((x) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(['genre-spelling', 'bpm-octave', 'low-bitrate', 'archive-candidates', 'no-genre']));
    expect(c.find((x) => x.kind === 'genre-spelling')!.examples[0]!.text).toContain('Tech House');
  });
});

describe('on the encrypted test library', () => {
  it('builds sets, crates and insights end to end quickly', async () => {
    const lib = await RekordboxLibrary.openFile(join(import.meta.dirname, 'fixtures', 'small', 'master.db'));
    const brain = DjBrain.for(lib);
    expect(DjBrain.for(lib)).toBe(brain);
    expect(brain.sessions.length).toBe(2);
    const t0 = performance.now();
    const plan = planSet(brain, { pool: lib.allTracks(), durationMin: 60, shape: 'peak' });
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(plan.steps.length).toBeGreaterThan(8);
    expect(plan.playMinutes).toBeGreaterThanOrEqual(55);
    const crates = smartCrates(brain, { today: '2024-12-31' });
    expect(crates.length).toBeGreaterThan(2);
    expect(findDuplicates(lib.allTracks()).some((g) => g.title === 'Glue')).toBe(true);
    lib.close();
  });
});

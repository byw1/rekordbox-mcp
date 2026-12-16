import { describe, expect, it } from 'vitest';
import { digCrate, DjBrain, findDuplicates, gigRecap, parseKey, recapCardSvg, suggestTags, type Track } from '../src/index.js';

let n = 0;
function tr(p: Partial<Track> & { key?: string }): Track {
  const id = p.id ?? `c${++n}`;
  const key = p.key ?? '8A';
  const k = parseKey(key);
  return {
    id, title: p.title ?? `Track ${id}`, artist: p.artist ?? `Artist ${id}`, album: '', genre: p.genre ?? 'House', label: '', remixer: '',
    key, camelot: k ? `${k.number}${k.letter}` : null, bpm: p.bpm ?? 124, durationSec: p.durationSec ?? 360, rating: p.rating ?? 3, color: null,
    comment: p.comment ?? '', year: null, dateAdded: p.dateAdded ?? '2022-01-01', playCount: p.playCount ?? 0, path: p.path ?? `/m/${id}.mp3`, fileType: 'mp3',
    bitrate: 320, myTags: p.myTags ?? [], analysed: true, isSample: false, source: 'local', anlzPath: null, _key: k, _text: '', _smart: {} as Track['_smart'],
  };
}

const brainOf = (tracks: Track[], sessions: Array<{ date: string; ids: string[] }> = []) => {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  return new DjBrain(tracks, sessions.map((s, i) => ({ session: { id: `h${i}`, name: `HISTORY ${s.date}`, date: s.date, trackCount: s.ids.length }, tracks: s.ids.map((x) => byId.get(x)!) })));
};

describe('crate digger', () => {
  it('digs up resting tracks that sound like recent gigs', () => {
    const played = Array.from({ length: 6 }, (_, i) => tr({ id: `p${i}`, genre: 'Tech House', bpm: 126, key: `${(i % 3) + 7}A` }));
    const fits = tr({ id: 'fits', genre: 'Tech House', bpm: 127, key: '8A', rating: 4 });
    const old = tr({ id: 'old', genre: 'Tech House', bpm: 126, key: '8A' });
    const offStyle = tr({ id: 'dnb', genre: 'Drum & Bass', bpm: 174, key: '3B' });
    const fresh = tr({ id: 'fresh', genre: 'Tech House', bpm: 126, dateAdded: '2026-12-01' });
    const brain = brainOf([...played, fits, old, offStyle, fresh], [
      { date: '2026-12-01', ids: played.map((t) => t.id) },
      { date: '2025-01-01', ids: ['old'] },
    ]);
    const dug = digCrate(brain, { today: '2026-12-16' });
    const ids = dug.tracks.map((d) => d.track.id);
    expect(ids.slice(0, 2)).toContain('fits');
    expect(ids).toContain('old');
    expect(ids).not.toContain('dnb');
    expect(ids).not.toContain('fresh');
    expect(ids).not.toContain('p0');
    expect(dug.tracks.find((d) => d.track.id === 'fits')!.why.join(' ')).toMatch(/never played/);
    expect(dug.tracks.find((d) => d.track.id === 'old')!.why[0]).toMatch(/2025-01-01/);
  });
});

describe('tag suggestions', () => {
  it('learns what a My Tag means and suggests it for similar tracks', () => {
    const warm = Array.from({ length: 6 }, (_, i) => tr({ id: `w${i}`, genre: 'Deep House', bpm: 118 + (i % 3), myTags: ['Warm up'] }));
    const peak = Array.from({ length: 6 }, (_, i) => tr({ id: `k${i}`, genre: 'Techno', bpm: 134 + (i % 2), myTags: ['Peak time'] }));
    const filler = Array.from({ length: 20 }, (_, i) => tr({ id: `f${i}`, genre: 'Pop', bpm: 100, myTags: ['Other'] }));
    const untaggedDeep = tr({ id: 'u1', genre: 'Deep House', bpm: 119 });
    const untaggedTechno = tr({ id: 'u2', genre: 'Techno', bpm: 135 });
    const noGenre = tr({ id: 'u3', genre: '', artist: 'Artist w0' });
    const s = suggestTags(brainOf([...warm, ...peak, ...filler, untaggedDeep, untaggedTechno, noGenre, tr({ artist: 'Artist w0', genre: 'Deep House' }), tr({ artist: 'Artist w0', genre: 'Deep House' })]));
    expect(s.find((x) => x.track.id === 'u1')).toMatchObject({ kind: 'myTag', value: 'Warm up' });
    expect(s.find((x) => x.track.id === 'u2')).toMatchObject({ kind: 'myTag', value: 'Peak time' });
    expect(s.find((x) => x.track.id === 'u3')).toMatchObject({ kind: 'genre', value: 'Deep House' });
    expect(s.every((x) => x.confidence >= 0.6)).toBe(true);
  });
});

describe('duplicates keep cues', () => {
  it('keeps the copy with cues even if the other is played more', () => {
    const a = tr({ id: 'a', artist: 'X', title: 'Song', playCount: 50 });
    const b = tr({ id: 'b', artist: 'X', title: 'Song', playCount: 0 });
    const g = findDuplicates([a, b], { cueCount: (id) => (id === 'b' ? 4 : 0) });
    expect(g[0]!.keepId).toBe('b');
    expect(g[0]!.why).toMatch(/cues/);
  });
});

describe('gig recap', () => {
  it('summarises a gig with debuts, comebacks, peak and a shareable card', () => {
    const t = Array.from({ length: 6 }, (_, i) => tr({ id: `r${i}`, bpm: 120 + i, key: `${8 + (i % 2)}A`, comment: `Energy ${4 + i}`, title: `Song <${i}>` }));
    const brain = brainOf(t, [
      { date: '2026-12-12', ids: t.map((x) => x.id) },
      { date: '2025-01-01', ids: ['r0'] },
      { date: '2026-11-01', ids: ['r1'] },
    ]);
    const r = gigRecap(brain, brain.findSession('last')!);
    expect(r.tracks).toBe(6);
    expect(r.debuts.map((x) => x.id)).toEqual(['r2', 'r3', 'r4', 'r5']);
    expect(r.comebacks.map((x) => x.id)).toEqual(['r0']);
    expect(r.peak).toMatchObject({ position: 6, energy: 9 });
    expect(r.longestFlow).toBe(5);
    expect(r.highlights.join(' ')).toMatch(/first time/);
    const svg = recapCardSvg(r, { title: 'Fabric', djName: 'DJ <Test>' });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('Fabric');
    expect(svg).toContain('DJ &lt;Test&gt;');
    expect(svg).not.toContain('<0>');
  });
});

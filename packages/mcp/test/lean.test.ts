import { describe, expect, it } from 'vitest';
import { leanJson } from '../src/lean.js';

describe('lean tool replies', () => {
  it('rounds decimals: BPM to 0.1, the rest to 0.01', () => {
    expect(JSON.parse(leanJson({ bpm: 124.3333, score: 0.67891, plays: 3, bpmRange: [120.041, 128.966] }))).toEqual({ bpm: 124.3, score: 0.68, plays: 3, bpmRange: [120.04, 128.97] });
  });

  it('leaves small replies alone and shortens big lists with a note', () => {
    const small = { tracks: [{ id: '1' }] };
    expect(leanJson(small)).toBe(JSON.stringify(small));
    const tracks = Array.from({ length: 500 }, (_, i) => ({ id: String(i), artist: 'Someone', title: `Track number ${i}`, genre: 'House' }));
    const model = { total: 500, tracks };
    const out = JSON.parse(leanJson(model, 4000));
    expect(JSON.stringify(out).length).toBeLessThan(4400);
    expect(out.total).toBe(500);
    expect(out.tracks[0].id).toBe('0');
    expect(out.tracks.length).toBeLessThan(500);
    expect(out._trimmed.tracks).toBe(`showing ${out.tracks.length} of 500`);
    expect(model.tracks).toHaveLength(500); // caller's object untouched
  });
});

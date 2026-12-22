/** The live demo's word rules, its in-memory file system and its hash. */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { minutesIn, route, type RouteContext } from '../router.js';
import { sha256 } from '../shims/crypto.js';
import { existsSync, promises as fsp, readdirSync, statSync } from '../shims/fs.js';

const ctx: RouteContext = { trackIds: ['7', '8', '9'], genres: ['House', 'Deep House', 'Techno'], playlists: ['Warm up', 'Sunday Sunset'] };
const tool = (q: string, c = ctx) => {
  const r = route(q, c);
  return r.kind === 'tool' ? [r.step.tool, r.step.args] : r;
};

describe('live demo question routing', () => {
  it('finds the next track', () => {
    expect(tool('What mixes after the last track I played?')).toEqual(['suggest_next_tracks', { track: 'last', limit: 8 }]);
    expect(tool('what mixes well with Lunar Club - Echoes?')).toEqual(['suggest_next_tracks', { track: 'Lunar Club - Echoes', limit: 8 }]);
    expect(tool('Take the energy up: what should I play next?')).toEqual(['suggest_next_tracks', { track: 'last', limit: 8, energy: 'up' }]);
  });

  it('builds sets', () => {
    expect(tool('Build me a 60-minute warm-up set')).toEqual(['build_set', { durationMin: 60, shape: 'warmup', name: 'Warm-up' }]);
    expect(tool('plan a 12 track deep house set 118-122')).toEqual(['build_set', { length: 12, genre: 'Deep House', bpmStart: 118, bpmEnd: 122, name: 'New set' }]);
    expect(tool('Build a 90-minute set like my last gig')).toMatchObject(['build_set', { durationMin: 90, like: 'last' }]);
    expect([minutesIn('two hour set'), minutesIn('an hour and a half'), minutesIn('techno')]).toEqual([120, 90, undefined]);
  });

  it('makes playlists from a search or from the last answer', () => {
    expect(route('Make a playlist called Sunday Sunset with four deep house tracks', ctx)).toEqual({ kind: 'playlist', name: 'Sunday Sunset', query: 'deep house', count: 4 });
    expect(route('Make a playlist called Friday with these', ctx)).toEqual({ kind: 'playlist', name: 'Friday', query: null, count: 100 });
    expect(route('create a playlist "Late one" with techno 128-134', ctx)).toMatchObject({ name: 'Late one', query: 'techno 128-134', count: 10 });
  });

  it('covers gigs, clean-up, undo, playlists and details', () => {
    expect(tool('Review my last gig')).toEqual(['gig_insights', { session: 'last' }]);
    expect(route('Find duplicates and missing files', ctx)).toEqual({ kind: 'health', merge: false });
    expect(route('Merge the duplicates', ctx)).toEqual({ kind: 'health', merge: true });
    expect(tool('Undo that')).toEqual(['undo_library_edit', {}]);
    expect(tool('Show me the Sunday Sunset playlist')).toEqual(['get_playlist', { playlist: 'Sunday Sunset' }]);
    expect(tool('What sounds like this?')).toEqual(['similar_tracks', { track: '7', limit: 10 }]);
    expect(tool('Plan the transitions and explain why they work')).toEqual(['plan_transitions', { trackIds: ['7', '8', '9'], explain: true }]);
  });

  it('searches for anything else', () => {
    expect(tool('Dark techno 128-134, never played out')).toEqual(['find_tracks', { query: 'Dark techno 128-134, never played out', limit: 25 }]);
    expect(tool('show me 5 star disco')).toEqual(['find_tracks', { query: '5 star disco', limit: 25 }]);
  });
});

describe('live demo stand-ins for Node', () => {
  it('hashes like SHA-256', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 5000]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 31) & 255);
      expect(Buffer.from(sha256(data)).toString('hex')).toBe(createHash('sha256').update(data).digest('hex'));
    }
  });

  it('keeps files in memory the way node:fs would', async () => {
    await expect(fsp.writeFile('/a/b.txt', 'x')).rejects.toMatchObject({ code: 'ENOENT' });
    await fsp.mkdir('/a/deep', { recursive: true });
    await fsp.writeFile('/a/deep/b.txt', 'hello');
    await fsp.rename('/a/deep', '/a/moved');
    expect(await fsp.readFile('/a/moved/b.txt', 'utf8')).toBe('hello');
    expect(statSync('/a/moved/b.txt').size).toBe(5);
    expect(readdirSync('/a')).toEqual(['moved']);
    await expect(fsp.rm('/a')).rejects.toMatchObject({ code: 'EISDIR' });
    await fsp.rm('/a', { recursive: true });
    expect(existsSync('/a/moved/b.txt')).toBe(false);
    await expect(fsp.readFile('/a/moved/b.txt')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

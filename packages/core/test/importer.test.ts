import { describe, expect, it } from 'vitest';
import {
  fetchPlaylist,
  ImportError,
  matchPlaylist,
  parseBeatportPage,
  parsePlaylistText,
  parsePlaylistUrl,
  parseSoundCloudPage,
  parseSpotifyEmbed,
  parseKey,
  shopLinks,
  similarity,
  splitArtists,
  splitTitle,
  type ExternalPlaylist,
  type FetchLike,
  type Track,
} from '../src/index.js';

let n = 0;
function tr(artist: string, title: string, p: Partial<Track> = {}): Track {
  const id = p.id ?? `t${++n}`;
  const k = parseKey('8A');
  return {
    id, title, artist, album: '', genre: 'Techno', label: '', remixer: p.remixer ?? '', key: '8A', camelot: '8A', bpm: p.bpm ?? 128, durationSec: p.durationSec ?? 400,
    rating: 0, color: null, comment: '', year: null, dateAdded: null, playCount: 0, path: `/m/${id}.mp3`, fileType: 'mp3', bitrate: 320, myTags: [], analysed: true,
    isSample: p.isSample ?? false, source: p.source ?? 'local', anlzPath: null, _key: k, _text: '', _smart: {} as Track['_smart'],
  };
}

const nextData = (data: unknown): string => `<html><head><title>x</title></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;

const SPOTIFY = nextData({
  props: { pageProps: { state: { data: { entity: { type: 'playlist', name: 'Techno Bunker', trackList: [
    { uri: 'spotify:track:1', title: 'Glue', subtitle: 'Bicep', duration: 269000 },
    { uri: 'spotify:track:2', title: 'Heaven Knows', subtitle: 'X CLUB., KETTAMA', duration: 238782 },
    { uri: 'spotify:track:3', title: 'Opus - Four Tet Remix', subtitle: 'Eric Prydz, Four Tet', duration: 300000 },
  ] } } } } },
});

const BEATPORT = nextData({
  props: { pageProps: { dehydratedState: { queries: [
    { state: { data: { id: 9, name: 'Peak Time Weapons', track_count: 2 } } },
    { state: { data: { results: [
      { id: 11, name: 'Your Mind', mix_name: 'Extended Mix', artists: [{ name: 'Adam Beyer' }, { name: 'Bart Skils' }], remixers: [], length_ms: 402000, bpm: 130, key: { name: 'A Minor' }, isrc: 'X1' },
      { id: 12, name: 'Glue', mix_name: 'Original Mix', artists: [{ name: 'Bicep' }], remixers: [], length_ms: 269000, bpm: 128, key: { name: 'G Minor' } },
    ] } } },
    { state: { data: { results: [{ id: 99, name: 'Unrelated', artists: [{ name: 'Someone' }] }] } } },
  ] } } },
});

const SOUNDCLOUD = `<html><script>window.__sc_hydration = ${JSON.stringify([
  { hydratable: 'user', data: {} },
  { hydratable: 'playlist', data: { title: 'Warehouse', track_count: 3, tracks: [
    { id: 1, title: 'Bicep - Glue', duration: 269000, publisher_metadata: { artist: 'Bicep', isrc: 'GB1' }, user: { username: 'bicep' } },
    { id: 2, title: 'Rain N Shower', duration: 142675, publisher_metadata: null, user: { username: 'Anaïs' } },
    { id: 3, kind: 'track' },
  ] } },
])};</script></html>`;

describe('playlist links', () => {
  it('recognises Spotify, Beatport and SoundCloud links', () => {
    expect(parsePlaylistUrl('https://open.spotify.com/playlist/37i9dQZF1DX8tZsk68tuDw?si=abc')).toMatchObject({ service: 'spotify', kind: 'playlist', id: '37i9dQZF1DX8tZsk68tuDw' });
    expect(parsePlaylistUrl('https://open.spotify.com/intl-de/album/abc123')).toMatchObject({ service: 'spotify', kind: 'album', id: 'abc123' });
    expect(parsePlaylistUrl('spotify:playlist:xyz')).toMatchObject({ service: 'spotify', id: 'xyz' });
    expect(parsePlaylistUrl('https://www.beatport.com/chart/peak-time/123456')).toMatchObject({ service: 'beatport', kind: 'chart' });
    expect(parsePlaylistUrl('https://soundcloud.com/dj/sets/warehouse')).toMatchObject({ service: 'soundcloud', kind: 'playlist', id: 'dj/sets/warehouse' });
    expect(parsePlaylistUrl('https://on.soundcloud.com/abc')).toMatchObject({ service: 'soundcloud', kind: 'short' });
    expect(parsePlaylistUrl('https://example.com/x')).toBeNull();
    expect(parsePlaylistUrl('not a url')).toBeNull();
  });
});

describe('service pages', () => {
  it('reads a Spotify embed page', () => {
    const p = parseSpotifyEmbed(SPOTIFY);
    expect(p.name).toBe('Techno Bunker');
    expect(p.tracks).toHaveLength(3);
    expect(p.tracks[1]).toMatchObject({ title: 'Heaven Knows', artists: ['X CLUB.', 'KETTAMA'], durationSec: 239 });
    expect(p.complete).toBe(true);
    expect(() => parseSpotifyEmbed('<html></html>')).toThrow(ImportError);
  });

  it('flags Spotify lists cut at 100', () => {
    const many = nextData({ props: { pageProps: { state: { data: { entity: { name: 'Big', trackList: Array.from({ length: 100 }, (_, i) => ({ title: `T${i}`, subtitle: 'A' })) } } } } } });
    const p = parseSpotifyEmbed(many);
    expect(p.complete).toBe(false);
    expect(p.notes[0]).toMatch(/Exportify/);
  });

  it('reads a Beatport chart page and picks the main track list', () => {
    const p = parseBeatportPage(BEATPORT);
    expect(p.name).toBe('Peak Time Weapons');
    expect(p.tracks.map((t) => t.title)).toEqual(['Your Mind', 'Glue']);
    expect(p.tracks[0]).toMatchObject({ artists: ['Adam Beyer', 'Bart Skils'], mix: 'Extended Mix', durationSec: 402, bpm: 130, key: 'A Minor', isrc: 'X1' });
  });

  it('reads a SoundCloud playlist page and reports hidden tracks', () => {
    const p = parseSoundCloudPage(SOUNDCLOUD);
    expect(p.name).toBe('Warehouse');
    expect(p.tracks).toEqual([
      expect.objectContaining({ title: 'Glue', artists: ['Bicep'], isrc: 'GB1' }),
      expect.objectContaining({ title: 'Rain N Shower', artists: ['Anaïs'] }),
    ]);
    expect(p.complete).toBe(false);
    expect(p.notes[0]).toMatch(/first 2 of 3/);
  });

  it('fetches through the embed URL with an injected fetch', async () => {
    const seen: string[] = [];
    const fake: FetchLike = async (url) => {
      seen.push(url);
      return { ok: true, status: 200, url, text: async () => SPOTIFY };
    };
    const p = await fetchPlaylist('https://open.spotify.com/playlist/abc?si=1', fake);
    expect(seen).toEqual(['https://open.spotify.com/embed/playlist/abc']);
    expect(p.tracks).toHaveLength(3);
    const notFound: FetchLike = async (url) => ({ ok: false, status: 404, url, text: async () => '' });
    await expect(fetchPlaylist('https://soundcloud.com/a/sets/b', notFound)).rejects.toThrow(/wasn't found/);
    await expect(fetchPlaylist('https://example.com/x', fake)).rejects.toThrow(/paste the track list/i);
    const down: FetchLike = async () => {
      throw new Error('ENOTFOUND');
    };
    await expect(fetchPlaylist('https://www.beatport.com/chart/x/1', down)).rejects.toThrow(/Couldn't reach www.beatport.com/);
  });
});

describe('pasted text', () => {
  it('reads an Exportify CSV', () => {
    const csv = 'Track URI,Track Name,Artist Name(s),Album Name,Track Duration (ms)\nspotify:track:1,"Glue","Bicep",Bicep,269000\nspotify:track:2,"Opus - Four Tet Remix","Eric Prydz,Four Tet",Opus,300000\n';
    const p = parsePlaylistText(csv);
    expect(p.tracks).toEqual([
      expect.objectContaining({ title: 'Glue', artists: ['Bicep'], durationSec: 269 }),
      expect.objectContaining({ title: 'Opus - Four Tet Remix', artists: ['Eric Prydz', 'Four Tet'] }),
    ]);
  });

  it('reads lines, tracklists and M3U', () => {
    const p = parsePlaylistText('1. Bicep - Glue\n02) Four Tet – Baby\n[00:12:30] Bonobo — Kerala\nStrings of Life by Rhythim Is Rhythim\nJust A Title\n');
    expect(p.tracks.map((t) => [t.artists.join('+'), t.title])).toEqual([
      ['Bicep', 'Glue'], ['Four Tet', 'Baby'], ['Bonobo', 'Kerala'], ['Rhythim Is Rhythim', 'Strings of Life'], ['', 'Just A Title'],
    ]);
    const m3u = parsePlaylistText('#EXTM3U\n#EXTINF:269,Bicep - Glue\n/Users/me/Music/Bicep - Glue.mp3\n#EXTINF:300,Four Tet - Baby\nC:\\Music\\Four Tet - Baby.mp3\n');
    expect(m3u.tracks.map((t) => [t.artists[0], t.title, t.durationSec])).toEqual([['Bicep', 'Glue', 269], ['Four Tet', 'Baby', 300]]);
  });
});

describe('matching', () => {
  it('normalises titles, versions and artists', () => {
    expect(splitTitle('Opus (Four Tet Remix)')).toMatchObject({ base: 'opus', version: 'four tet remix' });
    expect(splitTitle('Opus - Four Tet Remix')).toMatchObject({ base: 'opus', version: 'four tet remix' });
    expect(splitTitle('Glue (Original Mix)')).toMatchObject({ base: 'glue', version: '' });
    expect(splitTitle('Glue', 'Extended Mix')).toMatchObject({ base: 'glue', version: '' });
    expect(splitTitle('Lovely Day (feat. Karen Harding) [Extended]')).toMatchObject({ base: 'lovely day', version: '', featuring: ['Karen Harding'] });
    expect(splitTitle('Sing It Back (Boris Dlugosch Mix)').version).toBe('boris dlugosch mix');
    expect(splitArtists('A, B & C feat. D')).toEqual(['A', 'B', 'C', 'D']);
    expect(similarity('deadmau5', 'deadmaus')).toBeGreaterThan(0.8);
  });

  const lib = [
    tr('Bicep', 'Glue (Original Mix)', { id: 'glue', durationSec: 269 }),
    tr('Bicep', 'Glue (Hammer Remix)', { id: 'glue-rmx' }),
    tr('Eric Prydz', 'Opus (Four Tet Remix)', { id: 'opus-ft' }),
    tr('Eric Prydz', 'Opus', { id: 'opus' }),
    tr('Adam Beyer, Bart Skils', 'Your Mind (Extended Mix)', { id: 'mind', bpm: 130 }),
    tr('', 'Bonobo - Kerala', { id: 'kerala' }),
    tr('Deadmau5', 'Strobe', { id: 'strobe' }),
    tr('Kettama', 'Heaven Knows', { id: 'hk-stream', source: 'streaming' }),
    tr('Sampler', 'Kick 1', { id: 'kick', isSample: true }),
  ];

  it('matches across services, versions and messy local tags', () => {
    const pl: ExternalPlaylist = {
      service: 'spotify', name: 'Mix', complete: true, notes: [],
      tracks: [
        { title: 'Glue', artists: ['Bicep'], durationSec: 268 },
        { title: 'Opus - Four Tet Remix', artists: ['Eric Prydz', 'Four Tet'] },
        { title: 'Your Mind', mix: 'Extended Mix', artists: ['Adam Beyer', 'Bart Skils'], bpm: 130 },
        { title: 'Kerala', artists: ['Bonobo'] },
        { title: 'Strobe (Radio Edit)', artists: ['deadmau5'] },
        { title: 'Heaven Knows', artists: ['X CLUB.', 'KETTAMA'] },
        { title: 'Opus (Camelphat Remix)', artists: ['Eric Prydz'] },
        { title: 'Something Else Entirely', artists: ['Nobody'] },
      ],
    };
    const r = matchPlaylist(lib, pl);
    const got = r.matches.map((m) => [m.status, m.track?.id ?? null]);
    expect(got).toEqual([
      ['matched', 'glue'],
      ['matched', 'opus-ft'],
      ['matched', 'mind'],
      ['matched', 'kerala'],
      ['matched', 'strobe'],
      ['matched', 'hk-stream'],
      ['maybe', expect.stringMatching(/^opus/)],
      ['missing', null],
    ]);
    expect(r.matches[6]!.note).toMatch(/Different version/);
    expect(r).toMatchObject({ matched: 6, maybe: 1, missing: 1 });
  });

  it('does not match an original to a remix with certainty', () => {
    const r = matchPlaylist([lib[1]!], { service: 'text', name: 'x', complete: true, notes: [], tracks: [{ title: 'Glue', artists: ['Bicep'] }] });
    expect(r.matches[0]!.status).not.toBe('matched');
  });

  it('builds store search links', () => {
    expect(shopLinks({ title: 'Glue', artists: ['Bicep'], mix: 'Original Mix' }).beatport).toBe('https://www.beatport.com/search?q=Bicep%20Glue');
    expect(shopLinks({ title: 'Opus', artists: ['Eric Prydz'], mix: 'Four Tet Remix' }).bandcamp).toContain('Four%20Tet%20Remix');
  });

  it('is fast on a big library', () => {
    const big = Array.from({ length: 20_000 }, (_, i) => tr(`Artist ${i % 900}`, `Song number ${i} (Extended Mix)`, { id: `b${i}` }));
    const pl: ExternalPlaylist = { service: 'text', name: 'x', complete: true, notes: [], tracks: Array.from({ length: 100 }, (_, i) => ({ title: `Song number ${i * 37}`, artists: [`Artist ${(i * 37) % 900}`] })) };
    const t0 = performance.now();
    const r = matchPlaylist(big, pl);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(r.matched).toBe(100);
  });
});

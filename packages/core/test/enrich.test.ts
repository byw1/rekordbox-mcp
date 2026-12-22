/** Missing-file rescue, cue suggestions and MusicBrainz lookups (no network). */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkRelinkTarget,
  cueIdeas,
  findMovedFiles,
  LibraryEditor,
  LookupError,
  lookupTerms,
  onlineLookupBlocked,
  placeCues,
  readAnlzPath,
  RekordboxLibrary,
  relinkOps,
  searchUrl,
  suggestCues,
  TagLookup,
  tagOps,
  writeAnlzPath,
  type FetchLike,
} from '../src/index.js';
import { rewriteLibrary } from './helpers/synth.js';

const FIX = join(import.meta.dirname, 'fixtures');
const DAT = readFileSync(join(FIX, 'anlz', 'ANLZ0000.DAT'));
const EXT = readFileSync(join(FIX, 'anlz', 'ANLZ0000.EXT'));

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'rbc-enrich-'));
  // The fixture has no file sizes; Rekordbox always stores them. Track 5's stays unknown.
  copyFileSync(await rewriteLibrary(join(FIX, 'small', 'master.db'), (db) => db.exec("UPDATE djmdContent SET FileSize = CASE ID WHEN '4' THEN 777 WHEN '6' THEN 999 ELSE 5 END WHERE ID <> '5'")), join(dir, 'master.db'));
  const anlz = join(dir, 'share', 'PIONEER', 'USBANLZ', '001', 'x');
  mkdirSync(anlz, { recursive: true });
  const own = (b: Buffer): Buffer => writeAnlzPath(b, readAnlzPath(b)!, '/Users/dj/Music/00001.mp3')!;
  writeFileSync(join(anlz, 'ANLZ0000.DAT'), own(DAT));
  writeFileSync(join(anlz, 'ANLZ0000.EXT'), own(EXT));
  const editor = new LibraryEditor({ dbPath: join(dir, 'master.db'), dataDir: dir, source: 'override' }, { dir: join(dir, 'companion'), isRunning: async () => false });
  return { dir, editor, dat: join(anlz, 'ANLZ0000.DAT'), open: () => RekordboxLibrary.openFile(join(dir, 'master.db'), dir) };
}
/** Rekordbox stores forward slashes on Windows too. */
const fwd = (p: string): string => p.replace(/\\/g, '/');
const touch = (p: string): string => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, 'audio');
  return p;
};

describe('missing-file rescue', () => {
  it('finds moved files, relinks them with their analysis, and undoes it', async () => {
    const { dir, editor, dat, open } = await setup();
    const lib = await open();
    const moved = join(dir, 'home', 'Music', 'Moved');
    for (const n of ['00001', '00002', '00003', '00005']) touch(join(moved, `${n}.mp3`));
    touch(join(moved, '00004.flac')); // other type: not the same file
    const r = await findMovedFiles(lib, { folders: [moved], trackIds: ['1', '2', '3', '4', '5'], home: join(dir, 'home') });
    expect(r).toMatchObject({ checked: 5, missing: 5 });
    expect(r.matches.map((m) => m.track.id).sort()).toEqual(['1', '2', '3', '5']);
    expect(r.matches.filter((m) => m.confidence === 'sure').map((m) => m.track.id).sort()).toEqual(['1', '2', '3']);
    expect(r.matches.find((m) => m.track.id === '5')).toMatchObject({ confidence: 'maybe' });
    expect(r.moves).toEqual([expect.objectContaining({ to: fwd(moved), tracks: 3 })]);
    expect(r.notFound.map((t) => t.id)).toEqual(['4']);
    const before = readFileSync(join(dir, 'master.db'));
    const anlzBefore = readFileSync(dat);
    const plan = await editor.preview(relinkOps(r.matches));
    expect(plan.changes).toHaveLength(4);
    await editor.apply(plan.id);
    const after = await open();
    expect(fwd(after.track('1')!.path)).toBe(fwd(join(moved, '00001.mp3')));
    expect(after.cues('1')).toEqual(lib.cues('1'));
    expect(readAnlzPath(readFileSync(dat))).toBe(fwd(join(moved, '00001.mp3')));
    expect((await findMovedFiles(after, { trackIds: ['1', '2'], home: join(dir, 'home') })).missing).toBe(0);
    await editor.undo();
    expect(readFileSync(join(dir, 'master.db')).equals(before)).toBe(true);
    expect(readFileSync(dat).equals(anlzBefore)).toBe(true);
  });

  it('recognises a renamed file by its size and new name, and asks when the name says little', async () => {
    const { dir, open } = await setup();
    const lib = await open();
    const t = lib.track('6')!;
    const sized = (name: string): string => {
      const p = touch(join(dir, 'home', name));
      writeFileSync(p, Buffer.alloc(999));
      return p;
    };
    const find = async (folder: string) => (await findMovedFiles(lib, { folders: [join(dir, 'home', folder)], trackIds: ['6'], home: dir })).matches;
    const good = sized(join('a', `${t.artist} - ${t.title}.mp3`));
    expect(await find('a')).toMatchObject([{ to: good, confidence: 'likely' }]);
    sized(join('b', '00007.mp3'));
    expect((await find('b')).every((m) => m.confidence === 'maybe')).toBe(true);
  });

  it('refuses a different file type and a file that is not there', async () => {
    const { dir, open } = await setup();
    const t = (await open()).track('1')!;
    expect(await checkRelinkTarget(t, join(dir, 'no.mp3'))).toMatch(/no file/);
    expect(await checkRelinkTarget(t, touch(join(dir, 'a.wav')))).toMatch(/different file type/);
    expect(await checkRelinkTarget(t, touch(join(dir, 'a.mp3')))).toBeNull();
  });

  it('refuses to point two tracks at one file', async () => {
    const { dir, editor } = await setup();
    const f = touch(join(dir, 'a.mp3'));
    await expect(editor.preview([{ op: 'relocateTrack', trackId: '1', path: f }, { op: 'relocateTrack', trackId: '2', path: f }])).rejects.toThrow();
  });
});

describe('cue suggestions', () => {
  const beats = Array.from({ length: 641 }, (_, i) => ({ beat: (i % 4) + 1, bpm: 120, timeMs: i * 500 }));
  const phrase = (label: string, startBeat: number, endBeat: number) => ({ label, startBeat, endBeat, startMs: (startBeat - 1) * 500, endMs: (endBeat - 1) * 500 });
  const phrases = [phrase('Intro', 1, 65), phrase('Up', 65, 129), phrase('Chorus', 129, 257), phrase('Down', 257, 321), phrase('Up', 321, 385), phrase('Chorus', 385, 513), phrase('Outro', 513, 641)];

  it('marks intro, drop, breakdown, second drop and outro on the downbeat', () => {
    const ideas = cueIdeas({ beats, phrases, mood: 'high' } as never);
    const at = Object.fromEntries(ideas.map((i) => [i.name, i.timeMs]));
    expect(at).toMatchObject({ Intro: 0, Drop: 64000, Outro: 256000 });
    expect(ideas.every((i) => i.timeMs % 2000 === 0)).toBe(true);
    expect(cueIdeas({ beats: [], phrases: [], mood: null } as never)).toEqual([]);
    const placed = placeCues(ideas, [{ kind: 'hot', slot: 'A', timeMs: 5, loopEndMs: null, comment: '' } as never], { addToExisting: true });
    expect(placed.some((c) => c.slot === 'A')).toBe(false);
  });

  it('leaves tracks with cues alone and never replaces one', async () => {
    const { editor, open } = await setup();
    const lib = await open();
    const one = lib.track('1')!;
    const none = lib.allTracks().find((t) => !lib.cues(t.id).length)!;
    const r = await suggestCues(lib, [one, none]);
    expect(r.skipped.map((s) => s.reason).sort()).toEqual(['has-cues', 'no-phrases']);
    const more = await suggestCues(lib, [one], { addToExisting: true, as: 'both' });
    if (more.ops.length) {
      await editor.apply((await editor.preview(more.ops)).id);
      const now = (await open()).cues('1');
      for (const c of lib.cues('1')) expect(now).toContainEqual(expect.objectContaining({ timeMs: c.timeMs, slot: c.slot }));
    }
  });
});

describe('MusicBrainz lookup', () => {
  const reply = (body: unknown, status = 200) => ({ ok: status === 200, status, text: async () => JSON.stringify(body) }) as never;
  const track = (title: string, artist = 'Fisher', durationSec = 248) => ({ title, artist, durationSec });
  const rec = (o: Record<string, unknown>) => ({ id: 'r1', title: 'Losing It', length: 248000, 'artist-credit': [{ name: 'Fisher' }], 'first-release-date': '2018-07-13', releases: [], ...o });

  it('asks only about artist and title, with no personal details', async () => {
    const seen: Array<{ url: string; ua: string }> = [];
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, ua: init.headers['user-agent']! });
      return reply({ recordings: [] });
    }) as unknown as FetchLike;
    expect(await new TagLookup({ fetchImpl, dir: null, gapMs: 0 }).lookup(track('Losing It'))).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(searchUrl(lookupTerms(track('Losing It'))!));
    expect(seen[0]!.url).toMatch(/^https:\/\/musicbrainz\.org\//);
    expect(seen[0]!.ua).not.toMatch(/@|http/);
  });

  it('takes the year, label and genre from the original release, not a compilation', async () => {
    const releases = [
      { id: 'va', title: 'Music Awards 2018', date: '2018-07-14', status: 'Official', 'artist-credit': [{ name: 'Various Artists' }], 'release-group': { 'primary-type': 'Album' } },
      { id: 'own', title: 'Losing It', date: '2018-07-20', status: 'Official', 'artist-credit': [{ name: 'Fisher' }], 'release-group': { 'primary-type': 'Single' } },
    ];
    const fetchImpl = (async (url: string) =>
      reply(url.includes('/release/own') ? { 'artist-credit': [{ name: 'Fisher' }], 'label-info': [{ label: { name: 'Catch & Release' } }], 'release-group': { genres: [{ name: 'tech house', count: 5 }] } } : url.includes('/release/') ? { 'artist-credit': [{ name: 'Various Artists' }], 'label-info': [{ label: { name: 'Warner Music' } }] } : { recordings: [rec({ releases })] })) as unknown as FetchLike;
    const r = (await new TagLookup({ fetchImpl, dir: null, gapMs: 0 }).lookup(track('Losing It')))!;
    expect(r).toMatchObject({ year: 2018, label: 'Catch & Release', release: 'Losing It' });
    expect(r.genre?.toLowerCase()).toBe('tech house');
    const t = { id: '9', year: 1999, label: '', genre: '' } as never;
    expect(tagOps(t, r, ['year', 'label', 'genre']).map((o) => o.op)).toEqual(['setLabel', 'setGenre']); // never replaces a year
  });

  it('keeps remixes and originals apart', async () => {
    const ask = async (title: string, recordings: unknown[]) => new TagLookup({ fetchImpl: (async () => reply({ recordings })) as unknown as FetchLike, dir: null, gapMs: 0 }).lookup(track(title));
    expect(await ask('Losing It', [rec({ title: 'Losing It (Someone Remix)' })])).toBeNull();
    expect(await ask('Losing It (Someone Remix)', [rec({})])).toBeNull();
    expect(await ask('Losing It (Someone Remix)', [rec({ title: 'Losing It (Someone remix)' })])).not.toBeNull();
    expect(await ask('Losing It (Someone Remix)', [rec({ disambiguation: 'Someone remix' })])).not.toBeNull();
    expect(await ask('Losing It (Extended Mix)', [rec({ length: 372000 })])).not.toBeNull();
    expect(await ask('Losing It', [rec({ 'artist-credit': [{ name: 'Nobody' }] })])).toBeNull();
  });

  it('stays quick on a damaged title full of spaces', () => {
    const t0 = Date.now();
    for (const junk of [' ', '(', 'a - ', '(ft ']) {
      const title = `a${junk.repeat(200_000)}b`;
      const terms = lookupTerms({ title, artist: '' }) ?? { title, artists: [title] };
      expect(searchUrl(terms).length).toBeLessThan(10_000);
    }
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('waits its turn, retries when busy, remembers answers and explains failures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-mb-'));
    let n = 0;
    const fetchImpl = (async () => (++n === 1 ? reply({}, 503) : reply({ recordings: [rec({})] }))) as unknown as FetchLike;
    const a = new TagLookup({ fetchImpl, dir, gapMs: 20 });
    const t0 = Date.now();
    expect(await a.lookup(track('Losing It'))).toMatchObject({ year: 2018 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(35);
    await a.save();
    const again = new TagLookup({ fetchImpl: (async () => { throw new Error('offline'); }) as unknown as FetchLike, dir, gapMs: 0 });
    expect(await again.lookup(track('Losing It'))).toMatchObject({ year: 2018 });
    await expect(again.lookup(track('Other'))).rejects.toThrow(LookupError);
    expect(onlineLookupBlocked({ RBC_ONLINE_LOOKUP: 'off' })).toBe(true);
    expect(onlineLookupBlocked({})).toBe(false);
  });
});

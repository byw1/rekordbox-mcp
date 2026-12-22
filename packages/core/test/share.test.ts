import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildTracklist,
  compareHealth,
  defaultWrappedYear,
  DjBrain,
  djWrapped,
  escapeXml,
  fitText,
  formatTracklist,
  healthCard,
  HealthLog,
  healthScore,
  linkAt,
  parseClock,
  parseKey,
  pickBaseline,
  RekordboxLibrary,
  renderSetPage,
  setCard,
  startsFromHistory,
  textEms,
  titleKey,
  totalScore,
  webLink,
  wrappedCards,
  wrappedCaption,
  wrappedYears,
  type HealthInput,
  type Track,
} from '../src/index.js';
import { rewriteLibrary } from './helpers/synth.js';

let seq = 0;
function track(p: Partial<Track> = {}): Track {
  const id = p.id ?? String(++seq);
  const camelot = p.camelot === undefined ? '8A' : p.camelot;
  return {
    id, title: `Title ${id}`, artist: `Artist ${id}`, album: '', genre: 'House', label: 'Low Tide', remixer: '', key: 'Am', bpm: 124, durationSec: 300,
    rating: 0, color: null, comment: '', year: null, dateAdded: '2025-01-01', playCount: 0, path: `/m/${id}.mp3`, fileType: 'MP3', bitrate: 320, myTags: [],
    analysed: true, isSample: false, source: 'local', anlzPath: null, _text: '', _smart: {} as Track['_smart'],
    ...p, camelot, _key: camelot ? parseKey(camelot) : null,
  };
}
const gig = (id: string, date: string | null, tracks: Track[]) => ({ session: { id, name: `HISTORY ${date}`, date, trackCount: tracks.length }, tracks });

describe('DJ Wrapped', () => {
  const [a, b, c, d, e] = [track(), track(), track(), track({ genre: 'Techno', bpm: 132 }), track({ isSample: true })] as [Track, Track, Track, Track, Track];
  const brain = new DjBrain(
    [a, b, c, d, e],
    [
      gig('1', '2025-12-31', [a, b, c]),
      gig('2', '2026-03-01', [a, b, d]),
      gig('3', '2026-03-20', [e, a, b, c]),
      gig('4', '2026-07-04', [a, d, c]),
      gig('5', '2026-08-01', [a, b]), // too short to count
      gig('6', null, [a, b, c]),
    ],
  );
  const w = djWrapped(brain, 2026)!;

  it('counts only real sessions of that year', () => {
    expect(wrappedYears(brain)).toEqual([2026, 2025]);
    expect(w).toMatchObject({ sessions: 3, plays: 9, uniqueTracks: 4, previousSessions: 1, newTracks: 1 });
    expect(w.topTracks[0]).toMatchObject({ track: { id: a.id }, sessions: 3 });
    expect(w.signatureMix).toMatchObject({ from: { id: a.id }, to: { id: b.id }, times: 2 });
    expect(w.months[2]).toBe(2);
    expect(w.busiestMonth).toBe(2);
    expect(w.minutes).toBe(33); // three sets of 3 × 5 min × 70%, rounded per set
    expect(djWrapped(brain, 2024)).toBeNull();
  });

  it('shows last year in January, and falls back to a year that has history', () => {
    expect(defaultWrappedYear(brain, new Date(2027, 0, 5))).toBe(2026);
    expect(defaultWrappedYear(brain, new Date(2026, 5, 5))).toBe(2026);
    expect(defaultWrappedYear(brain, new Date(2030, 5, 5))).toBe(2026);
    expect(defaultWrappedYear(new DjBrain([a], []), new Date())).toBeNull();
  });

  it('makes one image per topic, safe for any track name', () => {
    const nasty = track({ title: '<script>alert("1")</script> & \u0007 \ud83d', artist: '夜の音楽 🎧' });
    const wild = djWrapped(new DjBrain([nasty, b, c], [gig('1', '2026-01-01', [nasty, b, c])]), 2026)!;
    for (const cards of [wrappedCards(w, { djName: 'A & B' }), wrappedCards(wild), wrappedCards(w, { story: true })]) {
      expect(cards[cards.length - 1]!.id).toBe('dj-wrapped-2026-summary');
      for (const card of cards) {
        expect(card.svg).not.toContain('<script');
        expect(card.svg).not.toMatch(/NaN|undefined|Infinity|&(?!(amp|lt|gt|quot|#39);)/);
        // eslint-disable-next-line no-control-regex
        expect(card.svg).not.toMatch(/[\u0000-\u0008]/);
      }
    }
    expect(wrappedCards(w).length).toBe(7);
    expect(wrappedCards(w, { story: true })[0]!.svg).toContain('height="1920"');
    expect(wrappedCaption(w)).toContain('3 sessions');
  });

  it('copes with tracks that have no key, genre, tempo or length', () => {
    const bare = [1, 2, 3].map(() => track({ camelot: null, genre: '', bpm: 0, durationSec: 0, artist: '' }));
    const cards = wrappedCards(djWrapped(new DjBrain(bare, [gig('1', '2026-01-01', bare)]), 2026)!);
    expect(cards.map((x) => x.svg).join('')).not.toMatch(/NaN|undefined|Infinity/);
  });
});

describe('card text', () => {
  it('shrinks, then shortens without cutting an emoji in half', () => {
    expect(fitText('Short', 40, 500)).toEqual({ text: 'Short', size: 40 });
    const long = fitText('🎧'.repeat(50), 40, 400);
    expect(long.text).toMatch(/^(🎧)+…$/u);
    expect(textEms(long.text) * long.size).toBeLessThanOrEqual(400);
    expect(escapeXml('a\ud83d<b>')).toBe('a&lt;b&gt;');
  });
});

describe('tracklists', () => {
  const ts = [track({ title: 'One (Original Mix)', artist: 'Aa' }), track({ title: 'Two - Dub', artist: 'B <3' }), track({ title: 'Three', artist: '', label: '' }), track({ title: 'Four', artist: 'Dd' })];
  const t0 = Date.UTC(2026, 0, 1);
  const at = (...mins: number[]) => mins.map((m) => t0 + m * 60_000);

  it('uses the history log when it looks like a real set', () => {
    const l = buildTracklist(ts, { playTimes: at(0, 4, 9, 14) });
    expect(l.timing).toBe('history');
    expect(l.entries.map((e) => e.startSec)).toEqual([0, 240, 540, 840]);
    expect(l.warnings).toEqual([]);
  });

  it('reads play times from a real library', async () => {
    const start = Date.UTC(2026, 4, 1, 22);
    const db = await rewriteLibrary(join(import.meta.dirname, 'fixtures', 'small', 'master.db'), (d) => {
      const rows = d.all<{ ID: string; HistoryID: string }>('SELECT ID, HistoryID FROM djmdSongHistory ORDER BY HistoryID, TrackNo');
      const n = new Map<string, number>();
      for (const r of rows) {
        const i = n.get(r.HistoryID) ?? 0;
        n.set(r.HistoryID, i + 1);
        d.run('UPDATE djmdSongHistory SET created_at = ? WHERE ID = ?', [new Date(start + i * 270_000).toISOString().replace('T', ' ').replace('Z', ' +00:00'), r.ID]);
      }
    });
    const lib = await RekordboxLibrary.openFile(db);
    const h = lib.histories().find((x) => x.trackCount > 1)!;
    const times = await lib.historyPlayTimes(h.id);
    expect(times).toHaveLength(h.trackCount);
    expect(startsFromHistory(times, h.trackCount)?.slice(0, 2)).toEqual([0, 270]);
    expect(await lib.historyPlayTimes('nope')).toEqual([]);
  });

  it('rejects log times that are not play times', () => {
    expect(startsFromHistory(at(0, 0, 0, 0), 4)).toBeNull(); // imported from USB in one go
    expect(startsFromHistory(at(0, 5, 4, 9), 4)).toBeNull(); // out of order
    expect(startsFromHistory(at(0, 5, 90, 95), 4)).toBeNull(); // long break
    expect(startsFromHistory([t0, null, t0, t0], 4)).toBeNull();
    expect(startsFromHistory(at(0, 5), 4)).toBeNull();
    expect(startsFromHistory(undefined, 4)).toBeNull();
  });

  it('fits estimates to the recording and keeps the first line at 0:00', () => {
    const l = buildTracklist(ts, { recordingSec: 1230, offsetSec: 30 });
    expect(l.timing).toBe('scaled');
    expect(l.entries.map((e) => e.startSec)).toEqual([0, 330, 630, 930]);
    expect(buildTracklist(ts).timing).toBe('estimate');
    // Tiny recordings still leave the ten seconds YouTube insists on.
    expect(buildTracklist(ts, { recordingSec: 12 }).entries.map((e) => e.startSec)).toEqual([0, 10, 20, 30]);
  });

  it('writes each site its own format', () => {
    const l = buildTracklist([...ts, ...Array.from({ length: 16 }, () => track({ title: 'Filler', artist: 'Zz' }))], { hide: [4] });
    const yt = formatTracklist(l, 'youtube').text.split('\n');
    expect(yt.slice(0, 4)).toEqual(['0:00 Aa - One', '3:30 B (3 - Two - Dub', '7:00 Three', '10:30 ID - ID']);
    expect(yt[18]).toMatch(/^1:03:00 /);
    const mc = formatTracklist(l, 'mixcloud').text.split('\n');
    expect(mc.slice(0, 4)).toEqual(['Aa - One - 00:00:00', 'B <3 - Two, Dub - 00:03:30', 'Unknown artist - Three - 00:07:00', 'ID - ID - 00:10:30']);
    const tl = formatTracklist(l, '1001tracklists').text.split('\n');
    expect(tl.slice(0, 4)).toEqual(['[00:00] Aa - One [LOW TIDE]', '[03:30] B <3 - Two - Dub [LOW TIDE]', '[07:00] Three', '[10:30] ID - ID']);
    expect(formatTracklist(buildTracklist(ts.slice(0, 2)), 'youtube').warnings[0]).toMatch(/at least three/);
  });

  it('reads lengths the way people write them', () => {
    expect(['1:02:30', '62:30', '90m', '1h 2m', '2 hours', '45 sec'].map(parseClock)).toEqual([3750, 3750, 5400, 3720, 7200, 45]);
    expect(['', 'soon', '12', '1:99'].map(parseClock)).toEqual([null, null, null, null]);
  });
});

describe('set page', () => {
  const ts = Array.from({ length: 25 }, (_, i) => track({ title: `T${i} <i>` }));
  const data = (link?: string) => ({ title: 'Night "One"', djName: 'Me', date: '2026-11-28', link, list: buildTracklist(ts, { hide: [2] }), lengthSec: 5000, tracks: ts.map(() => ({ bpm: 124, camelot: '8A', energy: 5 })) });

  it('is one self-contained page that never leaks a hidden track', () => {
    const html = renderSetPage(data('https://www.youtube.com/watch?v=abc'));
    expect(html).not.toMatch(/<(link|img|iframe)|src="http/);
    expect(html).not.toContain('<i>');
    expect(html).toContain('T0 &lt;i&gt;');
    expect(html).not.toContain('T1 &lt;i&gt;');
    expect(html).toContain('28 November 2026');
    expect(html).toContain('watch?v=abc&amp;t=210s');
    expect(setCard(data()).svg).toContain('and 6 more');
  });

  it('only links to web pages', () => {
    expect(renderSetPage(data('javascript:alert(1)'))).not.toContain('javascript:');
    expect(webLink('file:///etc/passwd')).toBeNull();
    expect(linkAt('https://www.mixcloud.com/me/set', 60)).toBeNull();
    expect(linkAt('https://notyoutube.com/x', 60)).toBeNull();
    expect(linkAt('https://youtu.be/abc?si=1', 61)).toBe('https://youtu.be/abc?si=1&t=61s');
  });
});

describe('library health score', () => {
  const input = (tracks: Track[], p: Partial<HealthInput> = {}): HealthInput => ({ tracks, playlistCount: () => 1, cueCount: () => 1, played: new Set(), missingFiles: 0, ...p });
  const clean = Array.from({ length: 100 }, () => track());

  it('gives a spotless library 100, and never rounds up to it', () => {
    expect(healthScore(input(clean))).toMatchObject({ score: 100, grade: 'Festival ready' });
    const almost = healthScore(input([...clean, track({ genre: '' })]));
    expect(almost.score).toBe(99);
    expect(almost.parts.find((p) => p.id === 'genres')!.fix).toMatch(/1 track without a genre/);
  });

  it('says what each fix is worth', () => {
    const h = healthScore(input(clean.map((t, i) => (i < 20 ? { ...t, analysed: false } : t))));
    const gain = h.parts.reduce((a, p) => a + p.gain, 0);
    expect(h.score).toBeLessThan(100);
    expect(Math.abs(100 - h.score - gain)).toBeLessThanOrEqual(1);
  });

  it('leaves missing files out when the music drive is unplugged or files were not checked', () => {
    const unplugged = healthScore(input(clean, { missingFiles: 90 }));
    expect(unplugged.score).toBe(100);
    expect(unplugged.notes[0]).toMatch(/not plugged in/);
    expect(healthScore(input(clean, { missingFiles: null })).parts.some((p) => p.id === 'files')).toBe(false);
    expect(healthScore(input(clean, { missingFiles: 10 })).score).toBeLessThan(95);
    expect(healthScore(input([])).parts).toEqual([]);
  });

  it('remembers scores per library and compares like with like', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-health-'));
    const log = new HealthLog(dir, '/a/master.db');
    const messy = healthScore(input(clean.map((t) => ({ ...t, genre: '' })), { missingFiles: 10 }));
    await log.add(messy, '2026-01-01T10:00:00Z');
    await log.add(messy, '2026-01-02T10:00:00Z'); // unchanged: not stored twice
    const mid = healthScore(input(clean.map((t, i) => (i < 50 ? { ...t, genre: '' } : t)), { missingFiles: 5 }));
    await log.add(mid, '2026-02-01T10:00:00Z');
    const records = await log.list();
    expect(records.map((r) => r.at.slice(0, 10))).toEqual(['2026-01-01', '2026-02-01']);
    expect(await new HealthLog(dir, '/b/master.db').list()).toEqual([]);
    expect(pickBaseline(records)!.at).toMatch(/^2026-01-01/);
    expect(pickBaseline(records, 'last')!.at).toMatch(/^2026-02-01/);
    expect(pickBaseline(records, '2026-01-20')!.at).toMatch(/^2026-01-01/);
    expect(pickBaseline([])).toBeNull();

    // This time files weren't checked, so they count for neither number.
    const now = healthScore(input(clean, { missingFiles: null }));
    const cmp = compareHealth(records[0]!, now)!;
    expect(cmp.after).toBe(100);
    expect(cmp.parts.some((p) => p.id === 'files')).toBe(false);
    expect(cmp.before).toBe(totalScore(records[0]!.parts.filter((p) => p.id !== 'files')));
    expect(healthCard(now, cmp).svg).toContain('where it was on 2026-01-01');
    expect(compareHealth(records[0]!, messy)).toBeNull();
  });
});

describe('odd titles', () => {
  it('stays fast on long runs of spaces and brackets', () => {
    const nasty = [`a${' '.repeat(50_000)}b`, '(ft'.repeat(20_000), '('.repeat(50_000)];
    const began = performance.now();
    for (const title of nasty) {
      titleKey(title);
      parseClock(title);
      formatTracklist(buildTracklist([track({ title })]), 'mixcloud');
    }
    expect(performance.now() - began).toBeLessThan(2000);
    expect(titleKey('Strobe  (feat. Someone) - Original Mix')).toBe('strobe');
  });
});

import { describe, expect, it } from 'vitest';
import { DjBrain, parseKey, periodLabel, periodOf, setTimeline, type GigTrackSession, type Track } from '../src/index.js';

function tr(id: string, genre: string, bpm: number): Track {
  const k = parseKey('8A');
  return {
    id, title: `T${id}`, artist: 'A', album: '', genre, label: '', remixer: '', key: '8A', camelot: '8A', bpm, durationSec: 360, rating: 0, color: null,
    comment: '', year: null, dateAdded: null, playCount: 0, path: `/m/${id}.mp3`, fileType: 'mp3', bitrate: 320, myTags: [], analysed: true,
    isSample: false, source: 'local', anlzPath: null, _key: k, _text: '', _smart: {} as Track['_smart'],
  };
}

describe('set history timeline', () => {
  // Jan–Mar: house ~122 BPM. Then a 2-month break. Jun–Aug: techno ~130 BPM with new tracks.
  const house = Array.from({ length: 12 }, (_, i) => tr(`h${i}`, 'House', 121 + (i % 3)));
  const techno = Array.from({ length: 30 }, (_, i) => tr(`t${i}`, 'Techno', 129 + (i % 3)));
  const sessions: GigTrackSession[] = [];
  const add = (date: string, tracks: Track[]) => sessions.push({ session: { id: date, name: `Gig ${date}`, date, trackCount: tracks.length }, tracks });
  add('2026-01-10', [...house.slice(0, 8)]);
  add('2026-01-24', [...house.slice(2, 10)]);
  add('2026-02-14', [...house.slice(0, 6), house[11]!]);
  add('2026-03-07', [...house.slice(1, 9)]);
  add('2026-06-01', [house[0]!, ...techno.slice(0, 10)]);
  add('2026-07-04', [house[0]!, ...techno.slice(5, 18)]);
  add('2026-07-25', [...techno.slice(10, 22)]);
  add('2026-08-15', [house[0]!, ...techno.slice(15, 30)]);
  sessions.push({ session: { id: 'nodate', name: 'Undated', date: null, trackCount: 1 }, tracks: [house[0]!] });
  const brain = new DjBrain([...house, ...techno], sessions);

  it('groups sessions by month with tempo, genres and debuts', () => {
    const tl = setTimeline(brain);
    expect(tl.totalSessions).toBe(8);
    expect(tl.undatedSessions).toBe(1);
    expect(tl.periods.map((p) => p.period)).toEqual(['2026-01', '2026-02', '2026-03', '2026-06', '2026-07', '2026-08']);
    const jan = tl.periods[0]!;
    expect(jan.sessions).toBe(2);
    expect(jan.genres[0]).toEqual({ genre: 'House', pct: 100 });
    expect(jan.bpm).toBeGreaterThan(120);
    expect(jan.bpm).toBeLessThan(124);
    expect(jan.debutsPct).toBeGreaterThan(50); // first gig is all debuts
    const jul = tl.periods.find((p) => p.period === '2026-07')!;
    expect(jul.genres[0]!.genre).toBe('Techno');
    expect(jul.sessionList).toHaveLength(2);
  });

  it('calls out the shifts and milestones', () => {
    const tl = setTimeline(brain);
    const text = tl.shifts.join(' ');
    expect(text).toMatch(/Tempo up \d/);
    expect(text).toMatch(/More Techno/);
    expect(text).toMatch(/Less House/);
    const ms = tl.milestones.map((m) => m.text).join(' ');
    expect(ms).toMatch(/Techno took over from House/);
    expect(ms).toMatch(/longest break: 86 days/);
    expect(tl.staples[0]!.track.id).toBe('h0');
  });

  it('supports quarters, years and date ranges', () => {
    expect(setTimeline(brain, { grain: 'quarter' }).periods.map((p) => p.period)).toEqual(['2026-Q1', '2026-Q2', '2026-Q3']);
    expect(setTimeline(brain, { grain: 'year' }).periods).toHaveLength(1);
    const summer = setTimeline(brain, { from: '2026-06-01', to: '2026-07' });
    expect(summer.periods.map((p) => p.period)).toEqual(['2026-06', '2026-07']);
    expect(periodOf('2026-11-03', 'quarter')).toBe('2026-Q4');
    expect(periodLabel('2026-03')).toBe('Mar 2026');
  });

  it('handles an empty history', () => {
    const tl = setTimeline(new DjBrain([], []));
    expect(tl).toMatchObject({ totalSessions: 0, periods: [], shifts: [] });
  });
});

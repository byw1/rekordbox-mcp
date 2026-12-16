import { describe, expect, it } from 'vitest';
import { EASE_CATALOGS } from '../ui/ease-i18n.js';
import { LANGS } from '../ui/i18n.js';
import { sayLine, trimModel } from '../src/voice.js';

const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

describe('ease-of-use translations', () => {
  const en = EASE_CATALOGS.en as Record<string, string>;
  for (const lang of LANGS) {
    it(`${lang} has every message with the same placeholders`, () => {
      const cat = EASE_CATALOGS[lang] as Record<string, string>;
      expect(Object.keys(cat).sort()).toEqual(Object.keys(en).sort());
      for (const [k, v] of Object.entries(en)) expect(placeholders(cat[k]!), `${lang}.${k}`).toEqual(placeholders(v));
    });
  }
});

describe('short, voice-friendly replies', () => {
  const t = (title: string, artist: string, bpm: number, camelot: string) => ({ title, artist, bpm, camelot });

  it('says the top pick and two alternatives', () => {
    const line = sayLine({ view: 'tracks', tracks: [t('Glue', 'Bicep', 130, '8A'), t('Opal', 'Bicep', 128, '9A'), t('Atlas', 'Bicep', 126, '7A'), t('X', 'Y', 1, '1A')] });
    expect(line).toBe('Glue by Bicep (8A, 130), or Opal by Bicep, or Atlas by Bicep.');
    expect(line!.split(' ').length).toBeLessThan(20);
  });

  it('covers sets, edits, problems and empty results', () => {
    expect(sayLine({ view: 'tracks', tracks: [] })).toBe('Nothing matches.');
    expect(sayLine({ view: 'set', tracks: [t('A', 'B', 120, '1A')], playTime: '1:02:00' })).toBe('1 tracks, 1:02:00, opening with A by B.');
    expect(sayLine({ view: 'applied', record: { summary: '1 playlist created' } })).toBe('Done: 1 playlist created.');
    expect(sayLine({ view: 'problem', problem: { title: 'Close Rekordbox to apply this.', action: { label: 'I closed Rekordbox, apply now' } } })).toBe(
      'Close Rekordbox to apply this. Tap "I closed Rekordbox, apply now".',
    );
    expect(sayLine(undefined)).toBeNull();
  });

  it('cuts long lists and says how many were left out', () => {
    const m = trimModel({ total: 40, tracks: Array.from({ length: 40 }, (_, i) => ({ id: i })), nested: { list: [1, 2, 3, 4, 5, 6, 7] } }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(m.tracks).toHaveLength(5);
    expect(m.tracksMore).toBe(35);
    expect(m.nested.list).toEqual([1, 2, 3, 4, 5]);
    expect(m.total).toBe(40);
  });
});

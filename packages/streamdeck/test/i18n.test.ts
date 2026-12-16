import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mixModeLabel } from '../src/companion.js';
import { k, KEY_CATALOGS, KEY_LANGS, setKeyLang } from '../src/i18n.js';
import { textWidth, wrap } from '../src/render.js';

const SD = join(import.meta.dirname, '..', 'com.byw1.rekordbox-companion.sdPlugin');
const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

afterEach(() => void setKeyLang('en'));

describe('key translations', () => {
  const en = KEY_CATALOGS.en as Record<string, string>;
  for (const lang of KEY_LANGS) {
    it(`${lang} has every string with the same placeholders`, () => {
      const cat = KEY_CATALOGS[lang] as Record<string, string>;
      expect(Object.keys(cat).sort()).toEqual(Object.keys(en).sort());
      for (const [key, v] of Object.entries(en)) expect(placeholders(cat[key]!), `${lang}.${key}`).toEqual(placeholders(v));
    });
  }

  it('follows the Stream Deck app language, falling back to English', () => {
    expect(setKeyLang('ja')).toBe('ja');
    expect(k('minLeft', { n: 12 })).toBe('残り12分');
    expect(mixModeLabel('up', true)).toBe('上げ ↑');
    expect(setKeyLang('zh_CN')).toBe('en');
    expect(k('minLeft', { n: 12 })).toBe('12 min left');
  });

  it('key labels fit on a key in every language', () => {
    const labels = ['lastPlayed', 'nextUp', 'stepBack', 'set', 'mix', 'keyNow', 'setTime', 'paused', 'setTimer', 'session', 'played', 'avgBpm', 'inKey', 'sets', 'onAir', 'trackClock', 'trackLeft', 'mixSoon', 'mixNow', 'askClaude'] as const;
    for (const lang of KEY_LANGS) {
      setKeyLang(lang);
      for (const l of labels) expect(textWidth(k(l).toUpperCase()), `${lang}.${l}`).toBeLessThanOrEqual(15);
    }
  });
});

describe('manifest translations', () => {
  const manifest = JSON.parse(readFileSync(join(SD, 'manifest.json'), 'utf8')) as { Actions: Array<{ UUID: string; Encoder?: unknown }> };
  for (const lang of ['es', 'de', 'ja']) {
    it(`${lang}.json names and describes every action`, () => {
      const loc = JSON.parse(readFileSync(join(SD, `${lang}.json`), 'utf8')) as Record<string, { Name?: string; Tooltip?: string; Encoder?: { TriggerDescription?: Record<string, string> } }>;
      expect(typeof loc.Name).toBe('string');
      expect(typeof loc.Description).toBe('string');
      for (const a of manifest.Actions) {
        expect(loc[a.UUID]?.Name, `${lang} ${a.UUID}`).toBeTruthy();
        expect(loc[a.UUID]?.Tooltip, `${lang} ${a.UUID}`).toBeTruthy();
        if (a.Encoder) expect(Object.keys(loc[a.UUID]?.Encoder?.TriggerDescription ?? {}).length).toBeGreaterThan(0);
      }
    });
  }
});

describe('wrap with full-width text', () => {
  it('breaks Japanese between characters and counts them double', () => {
    const lines = wrap('ハーモニックミックスのテスト用の長いタイトル', 15, 2);
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(textWidth(l)).toBeLessThanOrEqual(15);
    expect(lines[1]!.endsWith('…')).toBe(true);
  });
  it('keeps Latin behaviour', () => {
    expect(wrap('Glue', 15, 2)).toEqual(['Glue']);
    expect(wrap('Supercalifragilisticexpialidocious', 15, 2)).toEqual(['Supercalifragi…']);
  });
});

describe('key art contrast', () => {
  const lum = (r: number, g: number, b: number): number =>
    [r, g, b].map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  const hsl = (h: number, s: number, l: number): [number, number, number] => {
    const a = s * Math.min(l, 1 - l);
    const f = (n: number): number => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    return [f(0), f(8), f(4)];
  };
  it('dark key text on every Camelot chip colour meets 4.5:1', async () => {
    const { chipFill } = await import('../src/render.js');
    const text = lum(11, 11, 14);
    for (let n = 1; n <= 12; n++) {
      const hue = ((n - 1) * 30 + 90) % 360;
      expect(chipFill(hue)).toBe(`hsl(${hue} 75% 70%)`);
      const bg = lum(...hsl(hue, 0.75, 0.7));
      expect((bg + 0.05) / (text + 0.05), `${n}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

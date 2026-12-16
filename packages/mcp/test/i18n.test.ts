import { describe, expect, it } from 'vitest';
import { CATALOGS, LANGS, pickLang, setLang, t, tn } from '../ui/i18n.js';

const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

describe('panel translations', () => {
  const en = CATALOGS.en as Record<string, string>;
  for (const lang of LANGS) {
    it(`${lang} has every message with the same placeholders`, () => {
      const cat = CATALOGS[lang] as Record<string, string>;
      expect(Object.keys(cat).sort()).toEqual(Object.keys(en).sort());
      for (const [k, v] of Object.entries(en)) {
        expect(v.length, `${lang}.${k} empty`).toBeGreaterThan(0);
        expect(placeholders(cat[k]!), `${lang}.${k}`).toEqual(placeholders(v));
      }
    });
  }

  it('picks a language from the host locale', () => {
    expect(pickLang('pt-BR')).toBe('pt');
    expect(pickLang('ja_JP')).toBe('ja');
    expect(pickLang('de')).toBe('de');
    expect(pickLang('fr-FR')).toBe('en');
    expect(pickLang(undefined)).toBe('en');
  });

  it('fills placeholders and plurals', () => {
    setLang('en');
    expect(tn('tracks', 1)).toBe('1 track');
    expect(tn('tracks', 1234)).toBe('1,234 tracks');
    setLang('de');
    expect(tn('tracks', 1234)).toBe('1.234 Tracks');
    setLang('es');
    expect(tn('changes.unmatched', 2)).toBe('2 temas no están en tu biblioteca y se omitirán.');
    setLang('ja');
    expect(t('set.moved', { title: 'Glue', n: 3 })).toBe('Glue を 3 番目に移動しました');
    setLang('en');
  });
});

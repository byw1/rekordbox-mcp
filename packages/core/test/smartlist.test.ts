import { describe, it, expect } from 'vitest';
import { parseSmartList, matchesSmartList, type SmartFields } from '../src/smartlist.js';

const base: SmartFields = {
  title: 'Glue', artist: 'Bicep', album: 'Bicep', albumArtist: '', originalArtist: '', composer: '', remixer: '',
  genre: 'Deep House', label: 'Ninja Tune', key: 'Am', comment: '', fileName: 'glue.mp3', bpm100: 12200,
  rating: 4, playCount: 3, durationSec: 270, year: 2017, colorId: '0', myTagIds: [], stockDate: '', createdAt: '2024-01-01', releaseDate: '',
} as SmartFields;

const xml = (op: number, conds: string) => `<NODE Id="1" LogicalOperator="${op}" AutomaticUpdate="0">${conds}</NODE>`;
const cond = (prop: string, op: number, left: string, right = '', unit = '') =>
  `<CONDITION PropertyName="${prop}" Operator="${op}" ValueUnit="${unit}" ValueLeft="${left}" ValueRight="${right}"/>`;

describe('smartlist', () => {
  it('parses ALL/ANY and conditions', () => {
    const d = parseSmartList(xml(1, cond('genre', 8, 'house') + cond('bpm', 5, '12000', '12500')))!;
    expect(d.matchAll).toBe(true);
    expect(d.conditions).toHaveLength(2);
    expect(parseSmartList(xml(2, cond('genre', 1, 'x')))!.matchAll).toBe(false);
    expect(parseSmartList('<x/>')).toBeNull();
  });
  it('matches strings case-insensitively and BPM ranges', () => {
    expect(matchesSmartList(parseSmartList(xml(1, cond('genre', 8, 'HOUSE')))!, base)).toBe(true);
    expect(matchesSmartList(parseSmartList(xml(1, cond('bpm', 5, '12000', '12500')))!, base)).toBe(true);
    expect(matchesSmartList(parseSmartList(xml(1, cond('bpm', 3, '12800')))!, base)).toBe(false);
  });
  it('ALL vs ANY', () => {
    const c = cond('genre', 1, 'Techno') + cond('artist', 1, 'bicep');
    expect(matchesSmartList(parseSmartList(xml(1, c))!, base)).toBe(false);
    expect(matchesSmartList(parseSmartList(xml(2, c))!, base)).toBe(true);
  });
});

import { toLocalPath, cleanUserPath } from '../src/locate.js';
describe('paths', () => {
  it('normalises stored track paths', () => {
    expect(toLocalPath('C:/Music/a b.mp3', 'win32')).toBe('C:\\Music\\a b.mp3');
    expect(toLocalPath('/Users/x/a.mp3', 'darwin')).toBe('/Users/x/a.mp3');
    expect(toLocalPath('file://localhost/C:/Music/a%20b.mp3', 'win32')).toBe('C:\\Music\\a b.mp3');
    expect(toLocalPath('file:///Users/x/a%20b.mp3', 'darwin')).toBe('/Users/x/a b.mp3');
  });
  it('cleans pasted paths', () => {
    expect(cleanUserPath('  "/tmp/rekordbox"  ')).toBe('/tmp/rekordbox');
    expect(cleanUserPath('file:///tmp/my%20lib')).toBe('/tmp/my lib');
  });
});

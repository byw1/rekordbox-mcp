import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkUsb, compareLibraries, findDeviceExport, openDeviceLibrary, parseExportPdb, parseKey, prepTrack, renderGigSheet, type DeviceLibrary, type Track } from '../src/index.js';

const USB = join(__dirname, 'fixtures', 'usb');

let n = 0;
function tr(p: Partial<Track> & { key?: string }): Track {
  const id = p.id ?? `g${++n}`;
  const key = p.key ?? '8A';
  const k = parseKey(key);
  return {
    id, title: p.title ?? `Track ${id}`, artist: p.artist ?? `Artist ${id}`, album: '', genre: 'House', label: '', remixer: '',
    key, camelot: k ? `${k.number}${k.letter}` : null, bpm: p.bpm ?? 124, durationSec: p.durationSec ?? 360, rating: 3, color: null,
    comment: '', year: null, dateAdded: '2024-01-01', playCount: 0, path: p.path ?? `/m/${id}.mp3`, fileType: 'mp3',
    bitrate: p.bitrate ?? 320, myTags: [], analysed: p.analysed ?? true, isSample: false, source: p.source ?? 'local', anlzPath: null, _key: k, _text: '', _smart: {} as Track['_smart'],
  };
}

// ---------------------------------------------------------------- a tiny export.pdb writer for tests

const PAGE = 4096;
function dstr(s: string): Buffer {
  if (/^[\x20-\x7e]*$/.test(s) && s.length < 126) return Buffer.concat([Buffer.from([((s.length + 1) << 1) | 1]), Buffer.from(s, 'latin1')]);
  const body = Buffer.from(s, 'utf16le');
  const h = Buffer.alloc(4);
  h[0] = 0x90;
  h.writeUInt16LE(body.length + 4, 1);
  return Buffer.concat([h, body]);
}
function page(index: number, type: number, rows: Buffer[]): Buffer {
  const p = Buffer.alloc(PAGE);
  p.writeUInt32LE(index, 4);
  p.writeUInt32LE(type, 8);
  p.writeUInt32LE(index + 1, 12);
  p[24] = rows.length;
  p.writeUInt16LE(rows.length, 34);
  let at = 0x28;
  rows.forEach((r, i) => {
    r.copy(p, at);
    const g = Math.floor(i / 16);
    const gEnd = PAGE - g * 36;
    p.writeUInt16LE(at - 0x28, gEnd - 6 - (i % 16) * 2);
    p.writeUInt16LE(p.readUInt16LE(gEnd - 4) | (1 << (i % 16)), gEnd - 4);
    at += r.length;
  });
  return p;
}
function trackRow(id: number, title: string, path: string, artistId: number, keyId: number, bpm: number, dur: number, anlz: string): Buffer {
  const head = Buffer.alloc(94 + 42);
  head.writeUInt16LE(0x24, 0);
  head.writeUInt32LE(keyId, 32);
  head.writeUInt32LE(320, 48);
  head.writeUInt32LE(Math.round(bpm * 100), 56);
  head.writeUInt32LE(artistId, 68);
  head.writeUInt32LE(id, 72);
  head.writeUInt16LE(dur, 84);
  const strings: Buffer[] = [];
  let ofs = head.length;
  for (let i = 0; i < 21; i++) {
    const v = i === 17 ? title : i === 20 ? path : i === 19 ? path.split('/').pop()! : i === 14 ? anlz : '';
    const b = dstr(v);
    head.writeUInt16LE(ofs, 94 + i * 2);
    strings.push(b);
    ofs += b.length;
  }
  return Buffer.concat([head, ...strings]);
}
function buildPdb(): Buffer {
  const u32 = (...v: number[]) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x, i * 4)); return b; };
  const artist = (id: number, name: string) => { const b = Buffer.alloc(10); b.writeUInt16LE(0x60, 0); b.writeUInt32LE(id, 4); b[8] = 3; b[9] = 10; return Buffer.concat([b, dstr(name)]); };
  const tables: Array<[number, Buffer[]]> = [
    [0, [trackRow(10, 'Glue', '/Contents/Bicep/Glue.mp3', 1, 1, 128, 269, '/PIONEER/USBANLZ/P001/0001/ANLZ0000.DAT'), trackRow(11, 'Ünïcode Träck', '/Contents/X/u.mp3', 2, 1, 122, 300, '')]],
    [2, [artist(1, 'Bicep'), artist(2, 'Café')]],
    [5, [Buffer.concat([u32(1, 1), dstr('Am')])]],
    [7, [Buffer.concat([u32(0, 0, 1, 5, 0), dstr('Friday')])]],
    [8, [u32(2, 10, 5), u32(1, 11, 5)]],
  ];
  const header = Buffer.alloc(PAGE);
  header.writeUInt32LE(PAGE, 4);
  header.writeUInt32LE(tables.length, 8);
  const pages: Buffer[] = [header];
  tables.forEach(([type, rows], i) => {
    const idx = pages.length;
    header.writeUInt32LE(type, 28 + i * 16);
    header.writeUInt32LE(idx, 28 + i * 16 + 8);
    header.writeUInt32LE(idx, 28 + i * 16 + 12);
    pages.push(page(idx, type, rows));
  });
  return Buffer.concat(pages);
}

describe('export.pdb reader', () => {
  it('reads a real Rekordbox USB export', async () => {
    const d = parseExportPdb(readFileSync(join(USB, 'PIONEER', 'rekordbox', 'export.pdb')));
    expect(d.tracks).toHaveLength(2);
    expect(d.tracks[0]).toMatchObject({ title: 'Demo Track 1', artist: 'Loopmasters', key: 'Fm', camelot: '4A', bpm: 128, durationSec: 172, path: '/Contents/Loopmasters/UnknownAlbum/Demo Track 1.mp3' });
    expect(d.tracks[0]!.anlzPath).toMatch(/USBANLZ/);
    expect(findDeviceExport(join(USB, 'PIONEER', 'rekordbox'))?.root).toBe(USB);
    const lib = await openDeviceLibrary(USB);
    expect(lib?.tracks).toHaveLength(2);
    expect(await openDeviceLibrary('/nonexistent')).toBeNull();
  });

  it('reads playlists, artists, keys and UTF-16 strings', () => {
    const d = parseExportPdb(buildPdb());
    expect(d.tracks.map((t) => t.title)).toEqual(['Glue', 'Ünïcode Träck']);
    expect(d.tracks[0]).toMatchObject({ artist: 'Bicep', camelot: '8A', bpm: 128 });
    expect(d.tracks[1]!.artist).toBe('Café');
    expect(d.playlists).toEqual([expect.objectContaining({ id: '5', name: 'Friday', folder: false, trackIds: ['11', '10'] })]);
  });

  it('never throws on garbage', () => {
    expect(parseExportPdb(Buffer.alloc(10)).tracks).toEqual([]);
    expect(parseExportPdb(Buffer.from('not a database at all, really not')).tracks).toEqual([]);
    const broken = buildPdb();
    broken.fill(0xff, PAGE + 100, PAGE + 400);
    expect(() => parseExportPdb(broken)).not.toThrow();
  });
});

describe('gig prep', () => {
  it('flags what would go wrong at the gig', () => {
    const ok = prepTrack(tr({}), { fileExists: true, cues: [{ kind: 'memory', slot: null, timeMs: 0, loopEndMs: null, comment: '', color: null }], analysis: { beats: [{ beat: 1, bpm: 124, timeMs: 0 }], phrases: [] } });
    expect(ok.level).toBe('ok');
    const bad = prepTrack(tr({ path: '/m/x.ogg', analysed: false, bitrate: 128 }), { fileExists: false, cues: [], analysis: null });
    expect(bad.level).toBe('fail');
    const text = bad.issues.map((i) => i.text).join(' ');
    expect(text).toMatch(/missing/);
    expect(text).toMatch(/Not analysed/);
    expect(text).toMatch(/don't play on CDJs/);
    expect(text).toMatch(/No cues/);
    expect(prepTrack(tr({ path: '/m/x.flac' }), { fileExists: true, cues: [], analysis: null }).issues.some((i) => /CDJ-3000/.test(i.text))).toBe(true);
    expect(prepTrack(tr({ source: 'streaming' }), { fileExists: null, cues: [], analysis: null }).issues[0]!.text).toMatch(/internet/);
  });

  it('checks a set against the USB and compares libraries', () => {
    const device: DeviceLibrary = { ...parseExportPdb(buildPdb()), root: '/Volumes/STICK', name: 'STICK', pdbPath: '', exportedAt: null };
    const glue = tr({ title: 'Glue', artist: 'Bicep', path: '/Users/me/Music/Bicep/Glue.mp3', bpm: 128, durationSec: 270 });
    const regrid = tr({ title: 'Ünïcode Träck', artist: 'Café', path: '/Users/me/u.mp3', bpm: 123, durationSec: 300 });
    const absent = tr({ title: 'Nope' });
    const u = checkUsb([glue, regrid, absent], device);
    expect(u.checks.map((c) => c.level)).toEqual(['ok', 'warn', 'fail']);
    expect(u.missing).toBe(1);
    const c = compareLibraries([glue, absent], device);
    expect(c.missingOnDevice.map((t) => t.id)).toEqual([absent.id]);
    expect(c.onlyOnDevice.map((t) => t.title)).toEqual(['Ünïcode Träck']);
  });

  it('renders a printable sheet', () => {
    const t = tr({ title: 'A <b> & co' });
    const html = renderGigSheet({ name: 'Friday', venue: 'Club night', playTime: '1:00:00', rows: [{ track: t, energy: 6, startsAt: '0:00', hotCues: 2, memoryCues: 1, level: 'warn', mixNote: 'mix out at 5:00' }], tips: ['Read the floor'] });
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('A &lt;b&gt; &amp; co');
    expect(html).toContain('2H 1M');
    expect(html).toContain('Two USB sticks');
  });
});

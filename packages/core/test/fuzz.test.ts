/**
 * Fuzz tests for every parser that reads data we don't control: the encrypted
 * database and its WAL, the plain SQLite image and its schema, ANLZ analysis
 * files, smart playlist rules, Rekordbox XML and key names.
 *
 * The contract under fuzzing: bad input produces a clean, typed error or a
 * partial result. It never hangs, never throws a raw TypeError/RangeError, and
 * never allocates absurd amounts of memory.
 *
 * Runs a fixed seed in CI so failures reproduce. Set FUZZ_RUNS=5000 (and
 * optionally FUZZ_SEED) locally for a longer session.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  camelotCode,
  decryptDatabase,
  DecryptError,
  matchesSmartList,
  parseAnlz,
  parseKey,
  parseRekordboxXml,
  parseSmartList,
  RekordboxLibrary,
  type SmartFields,
} from '../src/index.js';
import { rewriteLibrary } from './helpers/synth.js';

const FIX = join(import.meta.dirname, 'fixtures');
const RUNS = Number(process.env.FUZZ_RUNS ?? 200);
const SEED = process.env.FUZZ_SEED ? Number(process.env.FUZZ_SEED) : 20261216;
const params = (scale = 1) => ({ numRuns: Math.max(10, Math.round(RUNS * scale)), seed: SEED });

const DB = readFileSync(join(FIX, 'small', 'master.db'));
const WAL_DB = readFileSync(join(FIX, 'wal', 'master.db'));
const WAL = readFileSync(join(FIX, 'wal', 'master.db-wal'));
const DAT = readFileSync(join(FIX, 'anlz', 'ANLZ0000.DAT'));
const EXT = readFileSync(join(FIX, 'anlz', 'ANLZ0000.EXT'));
const PAGE = 4096;

/** Flips, overwrites or truncates bytes of a buffer. */
const mutation = (len: number) =>
  fc.oneof(
    fc.record({ kind: fc.constant('flip' as const), at: fc.array(fc.nat(len - 1), { minLength: 1, maxLength: 8 }), bits: fc.integer({ min: 1, max: 255 }) }),
    fc.record({ kind: fc.constant('write' as const), at: fc.nat(len - 1), bytes: fc.uint8Array({ minLength: 1, maxLength: 64 }) }),
    fc.record({ kind: fc.constant('truncate' as const), to: fc.nat(len) }),
  );
type Mutation = { kind: 'flip'; at: number[]; bits: number } | { kind: 'write'; at: number; bytes: Uint8Array } | { kind: 'truncate'; to: number };
function mutate(src: Buffer, m: Mutation): Buffer {
  if (m.kind === 'truncate') return Buffer.from(src.subarray(0, m.to));
  const b = Buffer.from(src);
  if (m.kind === 'flip') for (const i of m.at) b[i]! ^= m.bits;
  else Buffer.from(m.bytes).copy(b, m.at);
  return b;
}

describe('fuzz: SQLCipher decryption', () => {
  it('any damage to master.db gives a DecryptError, never a crash', () => {
    // Keep the 16-byte salt intact for most runs (a new salt costs a full PBKDF2).
    fc.assert(
      fc.property(mutation(DB.length), (m) => {
        if (m.kind !== 'truncate' && (m.kind === 'flip' ? m.at.some((i) => i < 16) : m.at < 16)) return;
        try {
          decryptDatabase(mutate(DB, m), null);
        } catch (e) {
          expect(e).toBeInstanceOf(DecryptError);
        }
      }),
      params(),
    );
  });

  it('a damaged WAL is ignored or rejected cleanly, and never inflates the image', () => {
    const plain = decryptDatabase(WAL_DB, null);
    fc.assert(
      fc.property(mutation(WAL.length), (m) => {
        const wal = mutate(WAL, m);
        try {
          const r = decryptDatabase(WAL_DB, wal);
          // Never more pages than the file plus every frame in the WAL.
          const frames = Math.floor(Math.max(0, wal.length - 32) / (PAGE + 24));
          expect(r.pageCount).toBeLessThanOrEqual(plain.pageCount + frames);
        } catch (e) {
          expect(e).toBeInstanceOf(DecryptError);
        }
      }),
      params(),
    );
  });

  it('random bytes are rejected', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: PAGE * 3 }), (bytes) => {
        expect(() => decryptDatabase(Buffer.from(bytes), null)).toThrow(DecryptError);
      }),
      params(0.1),
    );
  });

  it('a WAL claiming an absurd database size is not trusted', () => {
    // Forge a frame header that says "commit, database is now 2^31 pages"
    // with a valid checksum chain: the reader must not try to allocate it.
    const wal = Buffer.from(WAL);
    const bigEndian = (wal.readUInt32BE(0) & 1) === 1;
    const sum = (buf: Buffer, start: number, end: number, s: [number, number]): [number, number] => {
      let [s0, s1] = s;
      for (let i = start; i < end; i += 8) {
        const x0 = bigEndian ? buf.readUInt32BE(i) : buf.readUInt32LE(i);
        const x1 = bigEndian ? buf.readUInt32BE(i + 4) : buf.readUInt32LE(i + 4);
        s0 = (s0 + x0 + s1) >>> 0;
        s1 = (s1 + x1 + s0) >>> 0;
      }
      return [s0, s1];
    };
    wal.writeUInt32BE(0x7fffffff, 32 + 4);
    let ck = sum(wal, 0, 24, [0, 0]);
    ck = sum(wal, 32, 40, ck);
    ck = sum(wal, 56, 56 + PAGE, ck);
    wal.writeUInt32BE(ck[0], 32 + 16);
    wal.writeUInt32BE(ck[1], 32 + 20);
    try {
      const r = decryptDatabase(WAL_DB, wal.subarray(0, 32 + PAGE + 24));
      expect(r.pageCount).toBeLessThan(10_000);
    } catch (e) {
      expect(e).toBeInstanceOf(DecryptError);
    }
  });
});

describe('fuzz: ANLZ analysis files', () => {
  const check = (dat: Buffer | null, ext: Buffer | null) => {
    const t0 = performance.now();
    const a = parseAnlz(dat, ext);
    expect(performance.now() - t0).toBeLessThan(500);
    for (const b of a.beats) expect(Number.isFinite(b.bpm) && Number.isFinite(b.timeMs)).toBe(true);
    for (const w of a.waveform) expect(w >= 0 && w <= 1).toBe(true);
    for (const p of a.phrases) expect(typeof p.label).toBe('string');
    // Output can't be bigger than the input could describe.
    expect(a.beats.length * 8).toBeLessThanOrEqual((dat?.length ?? 0) + (ext?.length ?? 0));
  };

  it('damaged .DAT and .EXT files never throw', () => {
    fc.assert(fc.property(mutation(DAT.length), mutation(EXT.length), (a, b) => check(mutate(DAT, a), mutate(EXT, b))), params());
  });

  it('random bytes with a valid file header never throw', () => {
    const head = Buffer.from(DAT.subarray(0, DAT.readUInt32BE(4)));
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 4096 }), (body) => {
        const buf = Buffer.concat([head, Buffer.from(body)]);
        buf.writeUInt32BE(buf.length, 8);
        check(buf, null);
      }),
      params(),
    );
  });

  it('tags with huge declared counts are bounded by the data present', () => {
    for (const tag of ['PQTZ', 'PWAV', 'PSSI']) {
      const hdr = Buffer.from(DAT.subarray(0, DAT.readUInt32BE(4)));
      const t = Buffer.alloc(64);
      t.write(tag, 0, 'latin1');
      t.writeUInt32BE(32, 4);
      t.writeUInt32BE(64, 8);
      t.writeUInt32BE(0xffffffff, 12);
      t.writeUInt32BE(0xffffffff, 16);
      t.writeUInt32BE(0xffffffff, 20);
      const buf = Buffer.concat([hdr, t]);
      buf.writeUInt32BE(buf.length, 8);
      check(buf, null);
    }
  });
});

describe('fuzz: smart playlists, keys and XML', () => {
  const fields: SmartFields = {
    title: 't', artist: 'a', album: '', albumArtist: '', originalArtist: '', composer: '', remixer: '', genre: 'House', label: '', key: 'Am',
    comment: '', fileName: 'x.mp3', bpm100: 12400, rating: 3, playCount: 2, durationSec: 300, year: 2020, colorId: '1', myTagIds: ['1'],
    stockDate: '2024-01-01', createdAt: '2024-01-01', releaseDate: null,
  } as SmartFields;

  it('smart list XML: any text parses or returns null; matching never throws', () => {
    const cond = fc
      .record({ p: fc.constantFrom('genre', 'bpm', 'rating', 'myTag', 'stockDate', 'grouping', 'nope', ''), op: fc.integer({ min: -5, max: 20 }), l: fc.string(), r: fc.string(), u: fc.constantFrom('', 'day', 'month', 'x') })
      .map((c) => `<CONDITION PropertyName="${c.p}" Operator="${c.op}" ValueUnit="${c.u}" ValueLeft="${c.l.replace(/"/g, '')}" ValueRight="${c.r.replace(/"/g, '')}"/>`);
    const doc = fc.oneof(
      fc.string({ maxLength: 300 }),
      fc.tuple(fc.integer({ min: -1, max: 3 }), fc.array(cond, { maxLength: 6 })).map(([op, cs]) => `<NODE Id="1" LogicalOperator="${op}">${cs.join('')}</NODE>`),
    );
    fc.assert(
      fc.property(doc, (xml) => {
        const def = parseSmartList(xml);
        if (def) expect(typeof matchesSmartList(def, fields)).toBe('boolean');
      }),
      params(),
    );
  });

  it('key parsing: any string gives null or a valid key that round-trips', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 8 }), fc.constantFrom('Am', 'F#m', 'Bb', 'bbm', 'E♭', '12A', '1d', '8 a', 'H', 'Cmaj', 'C minor')), (s) => {
        const k = parseKey(s);
        if (k) {
          expect(k.number).toBeGreaterThanOrEqual(1);
          expect(k.number).toBeLessThanOrEqual(12);
          expect(camelotCode(parseKey(camelotCode(k)))).toBe(camelotCode(k));
        }
      }),
      params(),
    );
  });

  it('Rekordbox XML: arbitrary documents parse or fail with a plain Error', () => {
    const track = fc.record({ id: fc.string({ maxLength: 5 }), name: fc.string({ maxLength: 10 }), loc: fc.oneof(fc.constant(''), fc.webUrl(), fc.string({ maxLength: 20 })) });
    const doc = fc.oneof(
      fc.string({ maxLength: 400 }),
      fc.tuple(fc.array(track, { maxLength: 5 }), fc.array(fc.string({ maxLength: 5 }), { maxLength: 5 }), fc.constantFrom('0', '1', 'x')).map(
        ([ts, refs, keyType]) =>
          `<?xml version="1.0"?><DJ_PLAYLISTS Version="1.0.0"><COLLECTION>${ts.map((t) => `<TRACK TrackID="${esc(t.id)}" Name="${esc(t.name)}" Location="${esc(t.loc)}"/>`).join('')}</COLLECTION>` +
          `<PLAYLISTS><NODE Type="0" Name="ROOT"><NODE Type="1" Name="P" KeyType="${keyType}">${refs.map((r) => `<TRACK Key="${esc(r)}"/>`).join('')}</NODE><NODE Name="odd"/></NODE></PLAYLISTS></DJ_PLAYLISTS>`,
      ),
    );
    fc.assert(
      fc.property(doc, (xml) => {
        try {
          const p = parseRekordboxXml(xml);
          expect(p.root).toBeDefined();
        } catch (e) {
          expect((e as Error).constructor.name).not.toMatch(/^(TypeError|RangeError)$/);
        }
      }),
      params(),
    );
  });

  it('Rekordbox XML: entity expansion bombs are refused quickly', () => {
    const lol = `<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa">${Array.from({ length: 9 }, (_, i) => `<!ENTITY ${'b'.repeat(i + 1)} "${`&${i ? 'b'.repeat(i) : 'a'};`.repeat(10)}">`).join('')}]><DJ_PLAYLISTS><PRODUCT Name="&bbbbbbbbb;"/></DJ_PLAYLISTS>`;
    const t0 = performance.now();
    try {
      const p = parseRekordboxXml(lol);
      expect((p.product ?? '').length).toBeLessThan(1_000_000);
    } catch {
      // refusing is fine
    }
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

describe('fuzz: library schema and values', () => {
  const SRC = join(FIX, 'golden', 'rb6', 'master.db');
  // Every column the reader may touch. Dropping any one must not break loading.
  const READ_COLUMNS: Record<string, string[]> = {
    djmdContent: ['Title', 'ArtistID', 'AlbumID', 'GenreID', 'LabelID', 'RemixerID', 'KeyID', 'BPM', 'Length', 'Rating', 'ColorID', 'Commnt', 'ReleaseYear', 'DateCreated', 'StockDate', 'created_at', 'DJPlayCount', 'FolderPath', 'FileType', 'BitRate', 'Analysed', 'AnalysisDataPath', 'OrgArtistID', 'ComposerID', 'FileNameL', 'ReleaseDate', 'ServiceID', 'rb_local_deleted'],
    djmdPlaylist: ['Name', 'Attribute', 'ParentID', 'Seq', 'SmartList', 'rb_local_deleted'],
    djmdSongPlaylist: ['TrackNo', 'rb_local_deleted'],
    djmdHistory: ['Name', 'Attribute', 'DateCreated', 'rb_local_deleted'],
    djmdSongHistory: ['TrackNo', 'rb_local_deleted'],
    djmdCue: ['InMsec', 'OutMsec', 'Kind', 'Comment', 'rb_local_deleted'],
    djmdAlbum: ['AlbumArtistID', 'Name'],
    djmdArtist: ['Name'],
    djmdKey: ['ScaleName'],
    djmdProperty: ['DBVersion'],
  };
  const TABLES = ['djmdArtist', 'djmdAlbum', 'djmdGenre', 'djmdLabel', 'djmdKey', 'djmdColor', 'djmdMyTag', 'djmdSongMyTag', 'djmdPlaylist', 'djmdSongPlaylist', 'djmdHistory', 'djmdSongHistory', 'djmdCue', 'djmdProperty'];

  async function exercise(path: string) {
    const lib = await RekordboxLibrary.openFile(path);
    try {
      lib.stats();
      lib.search({ text: 'glue', bpmMin: 100, compatibleWithKey: '8A' });
      lib.playlists();
      for (const p of lib.playlistList()) lib.playlistTracks(p.id);
      for (const h of lib.histories()) lib.historyTracks(h.id);
      lib.lastPlayed();
      const first = lib.allTracks()[0];
      if (first) {
        lib.cues(first.id);
        lib.suggestNext(first.id);
        lib.planSet({ seedId: first.id, length: 4 });
        await lib.analysis(first.id);
      }
      await lib.health({ checkFiles: false });
      return lib.size;
    } finally {
      lib.close();
    }
  }

  const dropColumn = (table: string, col: string) => (db: import('../src/index.js').MemoryDatabase) => {
    for (const r of db.all<{ name: string; sql: string | null }>("SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name = ?", [table])) {
      if (r.sql?.includes(`"${col}"`)) db.exec(`DROP INDEX "${r.name}"`);
    }
    db.exec(`ALTER TABLE "${table}" DROP COLUMN "${col}"`);
  };

  for (const [table, cols] of Object.entries(READ_COLUMNS)) {
    it(`loads without ${table}.{${cols.length} columns}, one at a time`, async () => {
      for (const col of cols) {
        const path = await rewriteLibrary(SRC, dropColumn(table, col));
        await expect(exercise(path), `${table}.${col}`).resolves.toBeGreaterThanOrEqual(0);
      }
    });
  }

  it('loads with any one table missing', async () => {
    for (const t of TABLES) {
      const path = await rewriteLibrary(SRC, (db) => db.exec(`DROP TABLE "${t}"`));
      await expect(exercise(path), t).resolves.toBeGreaterThanOrEqual(0);
    }
  });

  it('survives hostile values in any column', async () => {
    const hostile = fc.constantFrom<string>(
      'NULL', "''", "'not a number'", '-1', '9e999', '-9223372036854775808', "x'00ff00'", "'../../../../etc/passwd'",
      "char(0, 1, 65)", "'" + 'é'.repeat(3000) + "'", '1.5', "'2024-13-45'", "'file:///C:/%ZZ'",
    );
    const target = fc.constantFrom(
      ...Object.entries(READ_COLUMNS).flatMap(([t, cols]) => cols.filter((c) => c !== 'rb_local_deleted').map((c) => [t, c] as const)),
      ['djmdContent', 'ID'] as const,
      ['djmdSongPlaylist', 'ContentID'] as const,
      ['djmdSongPlaylist', 'PlaylistID'] as const,
      ['djmdPlaylist', 'ID'] as const,
    );
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(target, hostile), { minLength: 1, maxLength: 4 }), async (edits) => {
        const path = await rewriteLibrary(SRC, (db) => {
          for (const [[t, c], v] of edits) db.exec(`UPDATE OR IGNORE "${t}" SET "${c}" = ${v} WHERE rowid IN (SELECT rowid FROM "${t}" ORDER BY random() LIMIT 3)`);
        });
        await exercise(path);
      }),
      { ...params(0.1), numRuns: Math.max(15, Math.round(RUNS / 10)) },
    );
  });

  it('a corrupt (but correctly encrypted) SQLite image fails with a clear error', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 40 }), fc.nat(4000), fc.uint8Array({ minLength: 4, maxLength: 32 }), async (page, at, bytes) => {
        const path = await rewriteLibrary(SRC, () => {}, {
          corruptPlain: (img) => {
            const off = (page - 1) * PAGE + Math.min(at, PAGE - 80 - bytes.length);
            if (off + bytes.length < img.length) Buffer.from(bytes).copy(img, off);
          },
        });
        try {
          await exercise(path);
        } catch (e) {
          expect(e).toBeInstanceOf(Error);
          expect((e as Error).message.length).toBeGreaterThan(0);
        }
      }),
      { ...params(0.1), numRuns: Math.max(15, Math.round(RUNS / 10)) },
    );
  });
});

describe('fuzz: paths', () => {
  it('path helpers accept any string', async () => {
    const { toLocalPath, cleanUserPath, pathToLocation, locationToPath } = await import('../src/index.js');
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.constantFrom('file:///C:/%ZZ', 'file://localhost/%E0%A4%A', '\uD800x')), fc.constantFrom('darwin', 'win32'), (s, os) => {
        expect(typeof toLocalPath(s, os)).toBe('string');
        expect(typeof cleanUserPath(s)).toBe('string');
        expect(typeof locationToPath(pathToLocation(s))).toBe('string');
      }),
      params(),
    );
  });
});

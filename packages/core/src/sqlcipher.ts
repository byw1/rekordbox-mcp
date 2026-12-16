/**
 * Pure-JS reader for Rekordbox's SQLCipher 4 encrypted `master.db`.
 *
 * Rekordbox 6/7 encrypt their library with SQLCipher 4 using default settings.
 * Instead of shipping a native SQLCipher build (which breaks across Node/Electron
 * versions and makes installs fragile), we decrypt the file ourselves with
 * `node:crypto` into a plain SQLite image held in memory. The original file is
 * only ever *read*, so this code path cannot modify a user's library.
 *
 * SQLCipher 4 defaults: 4096-byte pages, PBKDF2-HMAC-SHA512 with 256,000
 * iterations, AES-256-CBC per page, and an 80-byte reserved tail per page
 * (16-byte IV + 64-byte HMAC-SHA512). Page 1 starts with the 16-byte KDF salt.
 */
import { createCipheriv, createDecipheriv, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { inflateSync } from 'node:zlib';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');
const SALT_LEN = 16;
const IV_LEN = 16;
const HMAC_LEN = 64;
const RESERVE = IV_LEN + HMAC_LEN; // 80
const KDF_ITER = 256_000;
const HMAC_SALT_MASK = 0x3a;
const DEFAULT_PAGE_SIZE = 4096;

/**
 * The master.db passphrase is the same for every Rekordbox install. It is kept
 * obfuscated here exactly as in pyrekordbox (MIT, © Dylan Jones), so users never
 * have to download or extract anything.
 */
const KEY_BLOB = 'PN_Pq^*N>(JYe*u^8;Yg76HuZ<mR13S?=>)b9;DpoTXV(6ItkU`}8*m6tx_I{Solh_N#dfe{v=';
const KEY_BLOB_XOR = Buffer.from('657f48f84c437cc1', 'latin1');
const B85_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~';

function base85Decode(input: string): Buffer {
  const pad = (5 - (input.length % 5)) % 5;
  const s = input + '~'.repeat(pad);
  const out = Buffer.alloc((s.length / 5) * 4);
  let o = 0;
  for (let i = 0; i < s.length; i += 5) {
    let v = 0;
    for (let j = 0; j < 5; j++) {
      const idx = B85_ALPHABET.indexOf(s[i + j]!);
      if (idx < 0) throw new Error('invalid base85 input');
      v = v * 85 + idx;
    }
    out.writeUInt32BE(v >>> 0, o);
    o += 4;
  }
  return out.subarray(0, out.length - pad);
}

let cachedPassphrase: string | undefined;

/** Returns the Rekordbox master.db passphrase. */
export function rekordboxPassphrase(): string {
  if (cachedPassphrase) return cachedPassphrase;
  const data = base85Decode(KEY_BLOB);
  for (let i = 0; i < data.length; i++) data[i]! ^= KEY_BLOB_XOR[i % KEY_BLOB_XOR.length]!;
  cachedPassphrase = inflateSync(data).toString('utf8');
  return cachedPassphrase;
}

export class DecryptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecryptError';
  }
}

interface CipherKeys {
  key: Buffer;
  hmacKey: Buffer;
}

const keyCache = new Map<string, CipherKeys>();

function deriveKeys(passphrase: string, salt: Buffer): CipherKeys {
  const cacheKey = passphrase + ':' + salt.toString('hex');
  const hit = keyCache.get(cacheKey);
  if (hit) return hit;
  const key = pbkdf2Sync(passphrase, salt, KDF_ITER, 32, 'sha512');
  const hmacSalt = Buffer.from(salt.map((b) => b ^ HMAC_SALT_MASK));
  const hmacKey = pbkdf2Sync(key, hmacSalt, 2, 32, 'sha512');
  const keys = { key, hmacKey };
  keyCache.set(cacheKey, keys);
  return keys;
}

/** Decrypts one encrypted page image (as stored on disk) into `out`. */
function decryptPage(
  page: Buffer,
  pgno: number,
  pageSize: number,
  keys: CipherKeys,
  out: Buffer,
  outOffset: number,
): boolean {
  const off = pgno === 1 ? SALT_LEN : 0;
  const encEnd = pageSize - RESERVE;
  const iv = page.subarray(encEnd, encEnd + IV_LEN);
  const mac = page.subarray(encEnd + IV_LEN, encEnd + RESERVE);

  const h = createHmac('sha512', keys.hmacKey);
  h.update(page.subarray(off, encEnd + IV_LEN));
  const pn = Buffer.alloc(4);
  pn.writeUInt32LE(pgno);
  h.update(pn);
  if (!timingSafeEqual(h.digest(), mac)) return false;

  const d = createDecipheriv('aes-256-cbc', keys.key, iv);
  d.setAutoPadding(false);
  const plain = Buffer.concat([d.update(page.subarray(off, encEnd)), d.final()]);
  plain.copy(out, outOffset + off);
  if (pgno === 1) SQLITE_HEADER.copy(out, outOffset);
  return true;
}

/** SQLite WAL checksum (see https://sqlite.org/fileformat2.html#walformat). */
function walChecksum(
  buf: Buffer,
  start: number,
  end: number,
  bigEndian: boolean,
  s: [number, number],
): [number, number] {
  let s0 = s[0];
  let s1 = s[1];
  for (let i = start; i < end; i += 8) {
    const x0 = bigEndian ? buf.readUInt32BE(i) : buf.readUInt32LE(i);
    const x1 = bigEndian ? buf.readUInt32BE(i + 4) : buf.readUInt32LE(i + 4);
    s0 = (s0 + x0 + s1) >>> 0;
    s1 = (s1 + x1 + s0) >>> 0;
  }
  return [s0, s1];
}

interface WalFrame {
  pgno: number;
  offset: number;
}

/**
 * Returns the committed frames of a WAL file (last write wins per page) and the
 * database size in pages after the last commit, or `null` if the WAL is empty
 * or not valid.
 */
function readWal(wal: Buffer, pageSize: number, filePages: number): { frames: Map<number, WalFrame>; nPages: number } | null {
  if (wal.length < 32) return null;
  const magic = wal.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return null;
  const bigEndian = (magic & 1) === 1;
  const walPageSize = wal.readUInt32BE(8);
  if (walPageSize !== pageSize) return null;
  const salt1 = wal.readUInt32BE(16);
  const salt2 = wal.readUInt32BE(20);
  let ck = walChecksum(wal, 0, 24, bigEndian, [0, 0]);
  if (ck[0] !== wal.readUInt32BE(24) || ck[1] !== wal.readUInt32BE(28)) return null;

  const frameSize = 24 + pageSize;
  const pending = new Map<number, WalFrame>();
  const committed = new Map<number, WalFrame>();
  let nPages = 0;
  for (let off = 32; off + frameSize <= wal.length; off += frameSize) {
    if (wal.readUInt32BE(off + 8) !== salt1 || wal.readUInt32BE(off + 12) !== salt2) break;
    ck = walChecksum(wal, off, off + 8, bigEndian, ck);
    ck = walChecksum(wal, off + 24, off + frameSize, bigEndian, ck);
    if (ck[0] !== wal.readUInt32BE(off + 16) || ck[1] !== wal.readUInt32BE(off + 20)) break;
    const pgno = wal.readUInt32BE(off);
    if (pgno < 1) break;
    pending.set(pgno, { pgno, offset: off + 24 });
    const commit = wal.readUInt32BE(off + 4);
    if (commit > 0) {
      // A commit can only grow the database by pages it actually wrote; anything
      // else is damage (or a forgery) and must not size our allocation.
      let maxPg = filePages;
      for (const k of committed.keys()) if (k > maxPg) maxPg = k;
      for (const k of pending.keys()) if (k > maxPg) maxPg = k;
      if (commit > maxPg) break;
      for (const [k, v] of pending) committed.set(k, v);
      pending.clear();
      nPages = commit;
    }
  }
  if (nPages === 0) return null;
  return { frames: committed, nPages };
}

export interface DecryptResult {
  /** A plain (unencrypted) SQLite database image, in rollback-journal mode. */
  bytes: Uint8Array;
  pageSize: number;
  pageCount: number;
  /** Number of pages taken from the WAL (changes Rekordbox hasn't checkpointed yet). */
  walPages: number;
  /** KDF salt of the source file (needed to re-encrypt with the same key). */
  salt: Buffer;
  /** Original header bytes 18/19 (file format write/read version; 2 = WAL mode). */
  fileFormat: [number, number];
  /** The decrypted main file without WAL frames (only with `keepPlainMain`). */
  plainMain?: { buf: Buffer; salt: Buffer };
}

/**
 * Decrypts a Rekordbox SQLCipher database image, applying any committed WAL
 * frames, into a plain SQLite image. Neither input is modified.
 */
export function decryptDatabase(
  db: Buffer,
  wal?: Buffer | null,
  passphrase: string = rekordboxPassphrase(),
  opts: {
    /**
     * The decrypted main file from an earlier call (`plainMain` of its result),
     * when master.db itself hasn't changed since. Only WAL frames are then
     * decrypted, which is what changes while Rekordbox is running. `db` may be
     * null in that case.
     */
    plainMain?: { buf: Buffer; salt: Buffer };
    /** Return the decrypted main file (before WAL frames) for reuse. */
    keepPlainMain?: boolean;
  } = {},
): DecryptResult {
  const pageSize = DEFAULT_PAGE_SIZE;
  let salt: Buffer;
  let filePages: number;
  let plain: Buffer | null = null;
  if (opts.plainMain) {
    salt = opts.plainMain.salt;
    plain = opts.plainMain.buf;
    filePages = Math.floor(plain.length / pageSize);
  } else {
    if (db.length < DEFAULT_PAGE_SIZE) throw new DecryptError('Database file is too small to be a Rekordbox library.');
    if (db.subarray(0, 16).equals(SQLITE_HEADER)) {
      throw new DecryptError('This database is not encrypted; it does not look like a Rekordbox 6/7 library.');
    }
    salt = Buffer.from(db.subarray(0, SALT_LEN));
    filePages = Math.floor(db.length / pageSize);
  }
  const keys = deriveKeys(passphrase, salt);

  if (!plain && opts.keepPlainMain) {
    // Decrypt the main file on its own first so it can be reused next time.
    plain = Buffer.alloc(filePages * pageSize);
    for (let pgno = 1; pgno <= filePages; pgno++) {
      if (!decryptPage(db.subarray((pgno - 1) * pageSize, pgno * pageSize), pgno, pageSize, keys, plain, (pgno - 1) * pageSize)) {
        if (pgno === 1) {
          throw new DecryptError(
            'Could not unlock the Rekordbox library. This Rekordbox version may use a new key; please report it.',
          );
        }
        throw new DecryptError(`Library page ${pgno} failed its integrity check (file may be mid-write).`);
      }
    }
  }

  const walInfo = wal && wal.length ? readWal(wal, pageSize, filePages) : null;
  const pageCount = walInfo ? walInfo.nPages : filePages;
  const out = Buffer.alloc(pageCount * pageSize);
  if (plain) plain.copy(out, 0, 0, Math.min(plain.length, out.length));

  let walPages = 0;
  for (let pgno = 1; pgno <= pageCount; pgno++) {
    const frame = walInfo?.frames.get(pgno);
    let page: Buffer;
    if (frame && wal) {
      page = wal.subarray(frame.offset, frame.offset + pageSize);
      walPages++;
    } else if (plain) {
      continue; // already copied from the decrypted main file (or beyond its end: zeroed)
    } else if (pgno <= filePages) {
      page = db.subarray((pgno - 1) * pageSize, pgno * pageSize);
    } else {
      continue; // page beyond end of file and not in WAL: leave zeroed
    }
    if (!decryptPage(page, pgno, pageSize, keys, out, (pgno - 1) * pageSize)) {
      if (pgno === 1) {
        throw new DecryptError(
          'Could not unlock the Rekordbox library. This Rekordbox version may use a new key; please report it.',
        );
      }
      throw new DecryptError(`Library page ${pgno} failed its integrity check (file may be mid-write).`);
    }
  }

  // Present the image as a plain rollback-journal database so it can be opened
  // from memory: file format read/write versions 1 = legacy, 2 = WAL.
  const fileFormat: [number, number] = [out[18]!, out[19]!];
  out[18] = 1;
  out[19] = 1;
  // Make the in-header page count authoritative.
  out.writeUInt32BE(pageCount, 28);
  out.writeUInt32BE(out.readUInt32BE(24), 92);

  return {
    bytes: new Uint8Array(out.buffer, out.byteOffset, out.length),
    pageSize,
    pageCount,
    walPages,
    salt,
    fileFormat,
    ...(opts.keepPlainMain && plain ? { plainMain: { buf: plain, salt } } : {}),
  };
}

/**
 * Encrypts a plain SQLite image (as produced by `decryptDatabase` and then
 * edited) back into Rekordbox's SQLCipher 4 format with the given salt, so the
 * result opens in Rekordbox with the same passphrase. Fresh random IVs are used
 * for every page. The plain image must keep 80 reserved bytes per page (it does
 * when it came from `decryptDatabase`). Input is not modified.
 */
export function encryptDatabase(
  plain: Uint8Array,
  salt: Buffer,
  opts: { fileFormat?: [number, number]; passphrase?: string } = {},
): Buffer {
  const pageSize = DEFAULT_PAGE_SIZE;
  const src = Buffer.from(plain.buffer, plain.byteOffset, plain.byteLength);
  if (src.length % pageSize !== 0) throw new DecryptError('Database image is not a whole number of pages.');
  if (!src.subarray(0, 16).equals(SQLITE_HEADER)) throw new DecryptError('Not a plain SQLite image.');
  if (src[20] !== RESERVE) throw new DecryptError('Database image lost its encryption reserve; refusing to write it.');
  if (salt.length !== SALT_LEN) throw new DecryptError('Bad salt.');
  const keys = deriveKeys(opts.passphrase ?? rekordboxPassphrase(), salt);
  const pageCount = src.length / pageSize;
  const out = Buffer.alloc(src.length);
  const encEnd = pageSize - RESERVE;
  for (let pgno = 1; pgno <= pageCount; pgno++) {
    const base = (pgno - 1) * pageSize;
    const page = Buffer.from(src.subarray(base, base + pageSize));
    const off = pgno === 1 ? SALT_LEN : 0;
    if (pgno === 1 && opts.fileFormat) {
      page[18] = opts.fileFormat[0];
      page[19] = opts.fileFormat[1];
    }
    const iv = randomBytes(IV_LEN);
    const c = createCipheriv('aes-256-cbc', keys.key, iv);
    c.setAutoPadding(false);
    const enc = Buffer.concat([c.update(page.subarray(off, encEnd)), c.final()]);
    const dst = out.subarray(base, base + pageSize);
    if (pgno === 1) salt.copy(dst, 0);
    enc.copy(dst, off);
    iv.copy(dst, encEnd);
    const h = createHmac('sha512', keys.hmacKey);
    h.update(dst.subarray(off, encEnd + IV_LEN));
    const pn = Buffer.alloc(4);
    pn.writeUInt32LE(pgno);
    h.update(pn);
    h.digest().copy(dst, encEnd + IV_LEN);
  }
  return out;
}

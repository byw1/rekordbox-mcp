/**
 * Stand-in for packages/core/src/sqlcipher.ts in the live demo. The demo's
 * library never leaves this tab, so it is kept as a plain SQLite image instead
 * of being encrypted the way Rekordbox does it (which would only cost time).
 */
import { Buffer } from 'buffer';

const PAGE = 4096;
const HEADER = 'SQLite format 3\0';

export class DecryptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecryptError';
  }
}

export const rekordboxPassphrase = (): string => '';

type PlainMain = { buf: Buffer; salt: Buffer };

export function decryptDatabase(db: Buffer | null, _wal?: Buffer | null, _passphrase?: string, opts: { plainMain?: PlainMain; keepPlainMain?: boolean } = {}) {
  const src = opts.plainMain?.buf ?? db;
  if (!src || src.length < PAGE || Buffer.from(src.subarray(0, 16)).toString('latin1') !== HEADER) throw new DecryptError('This is not a demo library.');
  const out = Buffer.from(src);
  const fileFormat: [number, number] = [out[18]!, out[19]!];
  out[18] = 1;
  out[19] = 1;
  const salt = Buffer.alloc(16);
  return {
    bytes: new Uint8Array(out.buffer, out.byteOffset, out.length),
    pageSize: PAGE,
    pageCount: out.length / PAGE,
    walPages: 0,
    salt,
    fileFormat,
    ...(opts.keepPlainMain ? { plainMain: { buf: Buffer.from(src), salt } } : {}),
  };
}

export function encryptDatabase(plain: Uint8Array, _salt: Buffer, opts: { fileFormat?: [number, number] } = {}): Buffer {
  const out = Buffer.from(plain);
  if (opts.fileFormat) [out[18], out[19]] = opts.fileFormat;
  return out;
}

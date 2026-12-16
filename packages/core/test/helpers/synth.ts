/**
 * Test helper: builds a new encrypted Rekordbox library from an existing one by
 * changing its plain SQLite image in memory, then re-encrypting it with the
 * real SQLCipher 4 format. Lets tests and fuzzers produce any library shape
 * (missing columns, odd values, corrupt rows) without Python or real data.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decryptDatabase, encryptDatabase, MemoryDatabase } from '../../src/index.js';

export async function rewriteLibrary(
  srcDbPath: string,
  mutate: (db: MemoryDatabase) => void | Promise<void>,
  opts: { dir?: string; corruptPlain?: (image: Buffer) => void } = {},
): Promise<string> {
  const dec = decryptDatabase(readFileSync(srcDbPath), null);
  const db = await MemoryDatabase.fromBytes(dec.bytes, { writable: true });
  let image: Buffer;
  try {
    await mutate(db);
    image = Buffer.from(db.export());
  } finally {
    db.close();
  }
  opts.corruptPlain?.(image);
  const enc = encryptDatabase(image, dec.salt, { fileFormat: dec.fileFormat });
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'rbc-synth-'));
  const out = join(dir, 'master.db');
  writeFileSync(out, enc);
  return out;
}

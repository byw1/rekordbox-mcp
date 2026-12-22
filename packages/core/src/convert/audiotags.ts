/**
 * Finds the tags Serato keeps inside audio files: ID3 GEOB frames (MP3, AIFF,
 * WAV), Vorbis comments (FLAC) and iTunes-style atoms (M4A). Reads only the
 * parts of the file that hold tags. Also writes a Serato GEOB frame into a
 * copy of an MP3's bytes; originals are never touched.
 */
import { open, type FileHandle } from 'node:fs/promises';

const MAX_TAG = 64 * 1024 * 1024;

const synchsafe = (b: Buffer, o: number): number => ((b[o]! & 0x7f) << 21) | ((b[o + 1]! & 0x7f) << 14) | ((b[o + 2]! & 0x7f) << 7) | (b[o + 3]! & 0x7f);
const toSynchsafe = (n: number): Buffer => Buffer.from([(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f]);

interface Frame {
  id: string;
  /** Whole frame, header included */
  raw: Buffer;
  body: Buffer;
}

interface Id3 {
  major: number;
  frames: Frame[];
  /** Bytes the tag takes up at the start of its container */
  size: number;
  /** False when the tag uses features we can read around but shouldn't rewrite */
  simple: boolean;
}

/** Parses an ID3v2.3/2.4 tag at the start of `buf`. */
export function parseId3(buf: Buffer): Id3 | null {
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return null;
  const major = buf[3]!;
  const flags = buf[5]!;
  const size = 10 + synchsafe(buf, 6) + (flags & 0x10 ? 10 : 0);
  if (major !== 3 && major !== 4) return { major, frames: [], size, simple: false };
  const tagUnsync = (flags & 0x80) !== 0;
  let data = buf.subarray(10, Math.min(buf.length, 10 + synchsafe(buf, 6)));
  if (tagUnsync && major === 3) data = undoUnsync(data);
  let o = 0;
  if (flags & 0x40) o = major === 4 ? synchsafe(data, 0) : data.readUInt32BE(0) + 4;
  const frames: Frame[] = [];
  while (o + 10 <= data.length && data[o] !== 0) {
    const id = data.toString('latin1', o, o + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const len = major === 4 ? synchsafe(data, o + 4) : data.readUInt32BE(o + 4);
    if (o + 10 + len > data.length) break;
    const raw = data.subarray(o, o + 10 + len);
    let body: Buffer = raw.subarray(10);
    const f = raw[9]!;
    // v2.4 per-frame extras: a data-length prefix and unsynchronisation. Compressed or encrypted frames are kept but not read.
    if (major === 4) {
      if (f & 0x01) body = body.subarray(4);
      if (f & 0x02) body = undoUnsync(body);
    }
    frames.push({ id, raw, body: (major === 4 ? f & 0x0c : f & 0xc0) ? Buffer.alloc(0) : body });
    o += 10 + len;
  }
  return { major, frames, size, simple: flags === 0 };
}

function undoUnsync(b: Buffer): Buffer {
  const out = Buffer.alloc(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i]!;
    if (b[i] === 0xff && b[i + 1] === 0) i++;
  }
  return out.subarray(0, n);
}

/** Splits a GEOB body into its description and data. */
function parseGeob(body: Buffer): { description: string; data: Buffer } | null {
  if (body.length < 4) return null;
  const wide = body[0] === 1 || body[0] === 2;
  let o = body.indexOf(0, 1) + 1; // MIME type is always Latin-1
  if (o <= 0) return null;
  const read = (): string | null => {
    let e = o;
    if (wide) while (e + 1 < body.length && (body[e] || body[e + 1])) e += 2;
    else while (e < body.length && body[e]) e++;
    if (e >= body.length) return null;
    const raw = body.subarray(o, e);
    o = e + (wide ? 2 : 1);
    return wide ? raw.toString('utf16le').replace(/^\ufeff/, '') : raw.toString('latin1');
  };
  if (read() === null) return null; // file name
  const description = read();
  return description === null ? null : { description, data: body.subarray(o) };
}

const geobs = (id3: Id3 | null, name: string): Buffer | null => {
  for (const f of id3?.frames ?? []) {
    if (f.id !== 'GEOB') continue;
    const g = parseGeob(f.body);
    if (g?.description === name) return g.data;
  }
  return null;
};

async function readAt(fh: FileHandle, pos: number, len: number): Promise<Buffer> {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fh.read(b, 0, len, pos);
  return b.subarray(0, bytesRead);
}

async function id3At(fh: FileHandle, pos: number): Promise<Id3 | null> {
  const head = await readAt(fh, pos, 10);
  if (head.length < 10 || head.toString('latin1', 0, 3) !== 'ID3') return null;
  const size = 20 + synchsafe(head, 6);
  return size > MAX_TAG ? null : parseId3(await readAt(fh, pos, size));
}

/** The unwrapped value of a base64 Serato field ("application/octet-stream", name, data). */
function decodeWrapped(text: string): Buffer | null {
  const b = Buffer.from(text.replace(/[^A-Za-z0-9+/]/g, ''), 'base64');
  const m = b.indexOf(0);
  const n = m < 0 ? -1 : b.indexOf(0, m + 2);
  return n < 0 ? null : b.subarray(n + 1);
}

async function flacMarkers(fh: FileHandle): Promise<Buffer | null> {
  let pos = 4;
  for (let i = 0; i < 128; i++) {
    const h = await readAt(fh, pos, 4);
    if (h.length < 4) return null;
    const len = h.readUIntBE(1, 3);
    if ((h[0]! & 0x7f) === 4) {
      const b = await readAt(fh, pos + 4, len);
      let o = 4 + b.readUInt32LE(0);
      const count = b.readUInt32LE(o);
      o += 4;
      for (let c = 0; c < count && o + 4 <= b.length; c++) {
        const l = b.readUInt32LE(o);
        const s = b.toString('utf8', o + 4, o + 4 + l);
        o += 4 + l;
        if (/^serato_markers_v2=/i.test(s)) return decodeWrapped(s.slice(18));
      }
      return null;
    }
    if (h[0]! & 0x80) return null;
    pos += 4 + len;
  }
  return null;
}

/** Child atoms of an M4A box held in memory. */
function atoms(b: Buffer): Array<{ type: string; body: Buffer }> {
  const out: Array<{ type: string; body: Buffer }> = [];
  for (let o = 0; o + 8 <= b.length; ) {
    const len = b.readUInt32BE(o);
    if (len < 8 || o + len > b.length) break;
    out.push({ type: b.toString('latin1', o + 4, o + 8), body: b.subarray(o + 8, o + len) });
    o += len;
  }
  return out;
}

async function m4aMarkers(fh: FileHandle): Promise<Buffer | null> {
  const size = (await fh.stat()).size;
  for (let pos = 0; pos + 8 <= size; ) {
    const h = await readAt(fh, pos, 16);
    let len = h.readUInt32BE(0);
    if (len === 1 && h.length === 16) len = Number(h.readBigUInt64BE(8));
    if (len === 0) len = size - pos;
    if (len < 8) return null;
    if (h.toString('latin1', 4, 8) === 'moov') {
      if (len > MAX_TAG) return null;
      const moov = await readAt(fh, pos + 8, len - 8);
      const child = (b: Buffer | undefined, type: string): Buffer | undefined => (b ? atoms(b).find((a) => a.type === type)?.body : undefined);
      const ilst = child(child(child(moov, 'udta'), 'meta')?.subarray(4), 'ilst');
      for (const a of ilst ? atoms(ilst) : []) {
        if (a.type !== '----') continue;
        const parts = atoms(a.body);
        const name = parts.find((p) => p.type === 'name')?.body.toString('utf8', 4);
        const data = parts.find((p) => p.type === 'data')?.body.subarray(8);
        if (name === 'markersv2' && data) return decodeWrapped(data.toString('latin1'));
      }
      return null;
    }
    pos += len;
  }
  return null;
}

/** An ID3 tag kept in a chunk of an AIFF (big-endian) or WAV (little-endian) file. */
async function chunkId3(fh: FileHandle, little: boolean): Promise<Id3 | null> {
  const size = (await fh.stat()).size;
  for (let pos = 12, n = 0; pos + 8 <= size && n < 1000; n++) {
    const h = await readAt(fh, pos, 8);
    if (h.length < 8) return null;
    if (/^id3 $/i.test(h.toString('latin1', 0, 4))) return id3At(fh, pos + 8);
    const len = little ? h.readUInt32LE(4) : h.readUInt32BE(4);
    pos += 8 + len + (len % 2);
  }
  return null;
}

/** The raw "Serato Markers2" data in an audio file, or null when it has none (or can't be read). */
export async function readSeratoMarkers(path: string): Promise<Buffer | null> {
  let fh: FileHandle;
  try {
    fh = await open(path, 'r');
  } catch {
    return null;
  }
  try {
    const head = await readAt(fh, 0, 12);
    const magic = head.toString('latin1', 0, 4);
    if (magic === 'fLaC') return await flacMarkers(fh);
    if (magic === 'FORM') return geobs(await chunkId3(fh, false), 'Serato Markers2');
    if (magic === 'RIFF') return geobs(await chunkId3(fh, true), 'Serato Markers2');
    if (head.toString('latin1', 4, 8) === 'ftyp') return await m4aMarkers(fh);
    return geobs(await id3At(fh, 0), 'Serato Markers2');
  } catch {
    return null; // damaged tags: the track simply has no cues to bring over
  } finally {
    await fh.close();
  }
}

/**
 * Returns the ID3 tag an MP3 copy should start with to carry `markers`, and
 * where the audio begins in the original. Every other frame is kept as is.
 * Null when the existing tag is of a kind that isn't safe to rebuild.
 */
export function mp3TagWithMarkers(start: Buffer, markers: Buffer): { tag: Buffer; audioAt: number } | null {
  const id3 = parseId3(start);
  if (id3 && (!id3.simple || (id3.major !== 3 && id3.major !== 4))) return null;
  const major = id3?.major ?? 4;
  const kept = (id3?.frames ?? []).filter((f) => {
    if (f.id !== 'GEOB') return true;
    // The older "Serato Markers_" would win over the new cues, so it goes too.
    const d = parseGeob(f.body)?.description;
    return d !== 'Serato Markers2' && d !== 'Serato Markers_';
  });
  const body = Buffer.concat([Buffer.from('\0application/octet-stream\0\0Serato Markers2\0', 'latin1'), markers]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const frame = Buffer.concat([Buffer.from('GEOB', 'latin1'), major === 4 ? toSynchsafe(body.length) : len, Buffer.alloc(2), body]);
  const frames = Buffer.concat([...kept.map((f) => f.raw), frame, Buffer.alloc(1024)]);
  return { tag: Buffer.concat([Buffer.from([0x49, 0x44, 0x33, major, 0, 0]), toSynchsafe(frames.length), frames]), audioAt: id3?.size ?? 0 };
}

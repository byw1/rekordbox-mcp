/**
 * Reads and rewrites the cue lists inside Rekordbox analysis files, so cue
 * edits made in master.db reach the .DAT/.EXT files too (CDJs and exports
 * read cues from there).
 *
 * Only the cue tags are rebuilt: PCOB (hot cues / memory cues, in .DAT and
 * .EXT) and PCO2 (extended cues with comments and colours, in .EXT). Every
 * other tag is copied byte for byte, and the result is parsed back and
 * compared before anything is written.
 *
 * Layouts: https://djl-analysis.deepsymmetry.org/rekordbox-export-analysis/anlz.html
 * and pyrekordbox's anlz structs (MIT, © Dylan Jones).
 */
import { anlzTags } from './anlz.js';

export interface AnlzCue {
  /** 0 = memory cue, 1–8 = hot cue A–H */
  hotCue: number;
  timeMs: number;
  /** Loop end, or null for a plain cue */
  loopEndMs: number | null;
  comment: string;
  /** Hot cue colour: palette code and RGB (all 0 = default) */
  colorCode: number;
  rgb: [number, number, number];
}

const NONE = 0xffffffff;

/** Hot cue letter for a djmdCue.Kind value (1,2,3,5,6,7,8,9 → A–H). */
export const KIND_TO_SLOT: Record<number, string> = { 1: 'A', 2: 'B', 3: 'C', 5: 'D', 6: 'E', 7: 'F', 8: 'G', 9: 'H' };
export const SLOT_TO_KIND: Record<string, number> = { A: 1, B: 2, C: 3, D: 5, E: 6, F: 7, G: 8, H: 9 };

/** djmdCue.Kind → ANLZ hot_cue number (0 memory, 1–8 = A–H). */
export function kindToHotCue(kind: number): number {
  const slot = KIND_TO_SLOT[kind];
  return slot ? slot.charCodeAt(0) - 64 : 0;
}

function sortCues(cues: AnlzCue[]): AnlzCue[] {
  return [...cues].sort((a, b) => a.hotCue - b.hotCue || a.timeMs - b.timeMs);
}

/** Reads the cues of one ANLZ file: PCO2 when present (it has comments), else PCOB. */
export function readAnlzCues(buf: Buffer): AnlzCue[] | null {
  const tags = anlzTags(buf);
  const pco2 = tags.filter((t) => t.type === 'PCO2');
  const pcob = tags.filter((t) => t.type === 'PCOB');
  if (!pco2.length && !pcob.length) return null;
  const out: AnlzCue[] = [];
  if (pco2.length) {
    for (const t of pco2) {
      const count = buf.readUInt16BE(t.start + 16);
      let o = t.start + t.lenHeader;
      for (let i = 0; i < count && o + 0x2c <= t.start + t.lenTag; i++) {
        if (buf.toString('latin1', o, o + 4) !== 'PCP2') break;
        const lenEntry = buf.readUInt32BE(o + 8);
        const loop = buf.readUInt32BE(o + 24);
        const lenComment = o + 0x2c <= o + lenEntry ? buf.readUInt32BE(o + 0x28) : 0;
        let comment = '';
        if (lenComment >= 2 && o + 0x2c + lenComment <= o + lenEntry) {
          comment = Buffer.from(buf.subarray(o + 0x2c, o + 0x2c + lenComment - 2)).swap16().toString('utf16le');
        }
        const c = o + 0x2c + lenComment;
        const hasColour = c + 4 <= o + lenEntry;
        out.push({
          hotCue: buf.readUInt32BE(o + 12),
          timeMs: buf.readUInt32BE(o + 20),
          loopEndMs: buf[o + 16] === 2 && loop !== NONE ? loop : null,
          comment,
          colorCode: hasColour ? buf[c]! : 0,
          rgb: hasColour ? [buf[c + 1]!, buf[c + 2]!, buf[c + 3]!] : [0, 0, 0],
        });
        o += lenEntry;
      }
    }
    return sortCues(out);
  }
  for (const t of pcob) {
    const count = buf.readUInt16BE(t.start + 18);
    let o = t.start + t.lenHeader;
    for (let i = 0; i < count && o + 0x28 <= t.start + t.lenTag; i++) {
      if (buf.toString('latin1', o, o + 4) !== 'PCPT') break;
      const lenEntry = buf.readUInt32BE(o + 8);
      const loop = buf.readUInt32BE(o + 36);
      out.push({ hotCue: buf.readUInt32BE(o + 12), timeMs: buf.readUInt32BE(o + 32), loopEndMs: buf[o + 28] === 2 && loop !== NONE ? loop : null, comment: '', colorCode: 0, rgb: [0, 0, 0] });
      o += lenEntry;
    }
  }
  return sortCues(out);
}

function pcob(type: 0 | 1, cues: AnlzCue[], unk: number, memoryCount: number): Buffer {
  const head = Buffer.alloc(0x18);
  head.write('PCOB', 0, 'latin1');
  head.writeUInt32BE(0x18, 4);
  head.writeUInt32BE(0x18 + cues.length * 0x38, 8);
  head.writeUInt32BE(type, 12);
  head.writeUInt16BE(unk, 16);
  head.writeUInt16BE(cues.length, 18);
  head.writeInt32BE(memoryCount, 20);
  const entries = cues.map((c, i) => {
    const e = Buffer.alloc(0x38);
    e.write('PCPT', 0, 'latin1');
    e.writeUInt32BE(0x1c, 4);
    e.writeUInt32BE(0x38, 8);
    e.writeUInt32BE(c.hotCue, 12);
    e.writeUInt32BE(0, 16); // status: not an active loop
    e.writeUInt32BE(0x10000, 20);
    // Linked order: previous and next entry (0xffff at the ends).
    e.writeUInt16BE(i === 0 ? 0xffff : i - 1, 24);
    e.writeUInt16BE(i === cues.length - 1 ? 0xffff : i + 1, 26);
    e[28] = c.loopEndMs !== null ? 2 : 1;
    e.writeUInt16BE(1000, 30);
    e.writeUInt32BE(c.timeMs >>> 0, 32);
    e.writeUInt32BE(c.loopEndMs !== null ? c.loopEndMs >>> 0 : NONE, 36);
    return e;
  });
  return Buffer.concat([head, ...entries]);
}

function pco2(type: 0 | 1, cues: AnlzCue[], unknown: number): Buffer {
  const entries = cues.map((c) => {
    const text = c.comment ? Buffer.concat([Buffer.from(c.comment, 'utf16le').swap16(), Buffer.alloc(2)]) : Buffer.alloc(0);
    const lenEntry = 0x38 + text.length;
    const e = Buffer.alloc(lenEntry);
    e.write('PCP2', 0, 'latin1');
    e.writeUInt32BE(0x10, 4);
    e.writeUInt32BE(lenEntry, 8);
    e.writeUInt32BE(c.hotCue, 12);
    e[16] = c.loopEndMs !== null ? 2 : 1;
    e[17] = 0x00;
    e[18] = 0x03;
    e[19] = 0xe8;
    e.writeUInt32BE(c.timeMs >>> 0, 20);
    e.writeUInt32BE(c.loopEndMs !== null ? c.loopEndMs >>> 0 : NONE, 24);
    e[28] = 0; // colour table row (memory cues); not used for hot cues
    e[29] = 0x01;
    e.writeUInt32BE(text.length, 0x28);
    text.copy(e, 0x2c);
    const col = 0x2c + text.length;
    e[col] = c.colorCode;
    e[col + 1] = c.rgb[0];
    e[col + 2] = c.rgb[1];
    e[col + 3] = c.rgb[2];
    return e;
  });
  const head = Buffer.alloc(0x14);
  head.write('PCO2', 0, 'latin1');
  head.writeUInt32BE(0x14, 4);
  head.writeUInt32BE(0x14 + entries.reduce((n, e) => n + e.length, 0), 8);
  head.writeUInt32BE(type, 12);
  head.writeUInt16BE(cues.length, 16);
  head.writeUInt16BE(unknown, 18);
  return Buffer.concat([head, ...entries]);
}

/**
 * Returns a copy of the ANLZ file with its cue tags replaced by `cues`, or
 * null when the file has no cue tags to replace (or does not parse). Hot cue
 * colours already in the file are kept for cues in the same slot.
 */
export function writeAnlzCues(buf: Buffer, cues: AnlzCue[]): Buffer | null {
  if (buf.length < 28 || buf.toString('latin1', 0, 4) !== 'PMAI') return null;
  const tags = anlzTags(buf);
  const lenHeader = buf.readUInt32BE(4);
  const lenFile = buf.readUInt32BE(8);
  const covered = tags.reduce((n, t) => n + t.lenTag, lenHeader);
  // Refuse files we don't fully understand (trailing bytes, truncated tags).
  if (covered !== lenFile || lenFile !== buf.length) return null;
  if (!tags.some((t) => t.type === 'PCOB' || t.type === 'PCO2')) return null;
  const old = readAnlzCues(buf) ?? [];
  const withColour = cues.map((c) => {
    if (c.hotCue === 0 || c.colorCode || c.rgb.some(Boolean)) return c;
    const prev = old.find((o) => o.hotCue === c.hotCue);
    return prev ? { ...c, colorCode: prev.colorCode, rgb: prev.rgb } : c;
  });
  const hot = sortCues(withColour.filter((c) => c.hotCue > 0));
  const memory = sortCues(withColour.filter((c) => c.hotCue === 0));
  const parts: Buffer[] = [Buffer.from(buf.subarray(0, lenHeader))];
  for (const t of tags) {
    const raw = buf.subarray(t.start, t.start + t.lenTag);
    if (t.type === 'PCOB') {
      const type = buf.readUInt32BE(t.start + 12) === 1 ? 1 : 0;
      parts.push(pcob(type, type ? hot : memory, buf.readUInt16BE(t.start + 16), buf.readInt32BE(t.start + 20)));
    } else if (t.type === 'PCO2') {
      const type = buf.readUInt32BE(t.start + 12) === 1 ? 1 : 0;
      parts.push(pco2(type, type ? hot : memory, buf.readUInt16BE(t.start + 18)));
    } else parts.push(Buffer.from(raw));
  }
  const out = Buffer.concat(parts);
  out.writeUInt32BE(out.length, 8);
  // Verify: the cues read back exactly, and every other tag is unchanged.
  const back = readAnlzCues(out);
  const norm = (list: AnlzCue[]) => sortCues(list).map((c) => `${c.hotCue}|${c.timeMs}|${c.loopEndMs}|${c.comment}`);
  const hasPco2 = tags.some((t) => t.type === 'PCO2');
  const want = hasPco2 ? withColour : withColour.map((c) => ({ ...c, comment: '' }));
  if (!back || JSON.stringify(norm(back)) !== JSON.stringify(norm(want))) return null;
  const others = (b: Buffer) => anlzTags(b).filter((t) => t.type !== 'PCOB' && t.type !== 'PCO2').map((t) => b.subarray(t.start, t.start + t.lenTag).toString('hex'));
  if (JSON.stringify(others(out)) !== JSON.stringify(others(buf))) return null;
  return out;
}

/** The audio path stored in an ANLZ file (its PPTH tag), or null. */
export function readAnlzPath(buf: Buffer): string | null {
  const t = anlzTags(buf).find((x) => x.type === 'PPTH');
  if (!t || t.lenTag < 16) return null;
  const len = buf.readUInt32BE(t.start + 12);
  if (len < 2 || len % 2 || 16 + len > t.lenTag) return null;
  return Buffer.from(buf.subarray(t.start + 16, t.start + 16 + len - 2)).swap16().toString('utf16le');
}

/**
 * Returns a copy of the ANLZ file with its audio path changed from `from` to
 * `to`. A file that names something else (an exported stick's own path, say)
 * or that isn't fully understood gives null, and should be left alone.
 */
export function writeAnlzPath(buf: Buffer, from: string, to: string): Buffer | null {
  if (readAnlzPath(buf) !== from) return null;
  const tags = anlzTags(buf);
  const lenHeader = buf.readUInt32BE(4);
  const covered = tags.reduce((n, t) => n + t.lenTag, lenHeader);
  if (covered !== buf.readUInt32BE(8) || covered !== buf.length) return null;
  const text = Buffer.concat([Buffer.from(to, 'utf16le').swap16(), Buffer.alloc(2)]);
  const parts: Buffer[] = [Buffer.from(buf.subarray(0, lenHeader))];
  for (const t of tags) {
    if (t.type !== 'PPTH') {
      parts.push(buf.subarray(t.start, t.start + t.lenTag));
      continue;
    }
    const head = Buffer.from(buf.subarray(t.start, t.start + 16));
    head.writeUInt32BE(16 + text.length, 8);
    head.writeUInt32BE(text.length, 12);
    parts.push(head, text);
  }
  const out = Buffer.concat(parts);
  out.writeUInt32BE(out.length, 8);
  return readAnlzPath(out) === to ? out : null;
}

/**
 * Minimal reader for Rekordbox ANLZ analysis files (.DAT / .EXT): beat grid,
 * phrases (song structure) and the overview waveform.
 *
 * Format reference: https://djl-analysis.deepsymmetry.org/rekordbox-export-analysis/anlz.html
 * PSSI unmasking ported from pyrekordbox (MIT, © Dylan Jones).
 */

export interface Beat {
  /** 1–4 position in the bar */
  beat: number;
  bpm: number;
  timeMs: number;
}

export type Mood = 'high' | 'mid' | 'low';

export interface Phrase {
  label: string;
  startBeat: number;
  endBeat: number;
  startMs: number | null;
  endMs: number | null;
  fill: boolean;
}

export interface AnlzData {
  beats: Beat[];
  mood: Mood | null;
  phrases: Phrase[];
  /** 0–1 heights, typically 400 columns */
  waveform: number[];
}

const PSSI_XOR_MASK = Buffer.from([0xcb, 0xe1, 0xee, 0xfa, 0xe5, 0xee, 0xad, 0xee, 0xe9, 0xd2, 0xe9, 0xeb, 0xe1, 0xe9, 0xf3, 0xe8, 0xe9, 0xf4, 0xe1]);

const PHRASE_LABELS: Record<Mood, Record<number, string>> = {
  high: { 1: 'Intro', 2: 'Up', 3: 'Down', 5: 'Chorus', 6: 'Outro' },
  mid: { 1: 'Intro', 2: 'Verse 1', 3: 'Verse 2', 4: 'Verse 3', 5: 'Verse 4', 6: 'Verse 5', 7: 'Verse 6', 8: 'Bridge', 9: 'Chorus', 10: 'Outro' },
  low: { 1: 'Intro', 2: 'Verse 1', 3: 'Verse 1', 4: 'Verse 1', 5: 'Verse 2', 6: 'Verse 2', 7: 'Verse 2', 8: 'Bridge', 9: 'Chorus', 10: 'Outro' },
};

/** The tags of an ANLZ file, in order (type, offset, header and total length). */
export function anlzTags(buf: Buffer): Array<{ type: string; start: number; lenHeader: number; lenTag: number }> {
  const out: Array<{ type: string; start: number; lenHeader: number; lenTag: number }> = [];
  if (buf.length < 28 || buf.toString('latin1', 0, 4) !== 'PMAI') return out;
  const lenHeader = buf.readUInt32BE(4);
  const lenFile = Math.min(buf.readUInt32BE(8), buf.length);
  let i = lenHeader;
  while (i + 12 <= lenFile) {
    const type = buf.toString('latin1', i, i + 4);
    const tagHeader = buf.readUInt32BE(i + 4);
    const lenTag = buf.readUInt32BE(i + 8);
    if (lenTag < 12 || i + lenTag > buf.length) break;
    out.push({ type, start: i, lenHeader: tagHeader, lenTag });
    i += lenTag;
  }
  return out;
}

function parsePQTZ(buf: Buffer, start: number): Beat[] {
  const count = buf.readUInt32BE(start + 20);
  const beats: Beat[] = [];
  let o = start + 24;
  for (let n = 0; n < count && o + 8 <= buf.length; n++, o += 8) {
    beats.push({ beat: buf.readUInt16BE(o), bpm: buf.readUInt16BE(o + 2) / 100, timeMs: buf.readUInt32BE(o + 4) });
  }
  return beats;
}

function parsePSSI(raw: Buffer, start: number, lenTag: number): { mood: Mood | null; entries: Array<{ beat: number; kind: number; fill: boolean }>; endBeat: number } {
  const tag = Buffer.from(raw.subarray(start, start + lenTag));
  const lenEntries = tag.readUInt16BE(16);
  let moodRaw = tag.readUInt16BE(18);
  if (moodRaw < 1 || moodRaw > 3) {
    // Garbled (exported) PSSI: unmask everything after byte 18.
    const version = tag.readUInt16BE(12);
    const maskStart = version % PSSI_XOR_MASK.length;
    for (let x = 0; x < tag.length - 18; x++) {
      const mask = (PSSI_XOR_MASK[(x + maskStart) % PSSI_XOR_MASK.length]! + lenEntries) & 0xff;
      tag[18 + x]! ^= mask;
    }
    moodRaw = tag.readUInt16BE(18);
  }
  const mood: Mood | null = moodRaw === 1 ? 'high' : moodRaw === 2 ? 'mid' : moodRaw === 3 ? 'low' : null;
  const endBeat = tag.readUInt16BE(26);
  const entries: Array<{ beat: number; kind: number; fill: boolean }> = [];
  for (let n = 0; n < lenEntries; n++) {
    const o = 32 + n * 24;
    if (o + 24 > tag.length) break;
    entries.push({ beat: tag.readUInt16BE(o + 2), kind: tag.readUInt16BE(o + 4), fill: tag.readUInt8(o + 21) !== 0 });
  }
  return { mood, entries, endBeat };
}

function parsePWAV(buf: Buffer, start: number): number[] {
  const len = buf.readUInt32BE(start + 12);
  const out: number[] = [];
  for (let n = 0; n < len && start + 20 + n < buf.length; n++) out.push((buf.readUInt8(start + 20 + n) & 0x1f) / 31);
  return out;
}

function beatToMs(beats: Beat[], beatNumber: number): number | null {
  if (!beats.length || beatNumber < 1) return null;
  const idx = Math.min(beatNumber - 1, beats.length - 1);
  const b = beats[idx]!;
  if (beatNumber - 1 <= beats.length - 1) return b.timeMs;
  // Extrapolate past the end of the grid.
  return Math.round(b.timeMs + ((beatNumber - 1 - idx) * 60000) / (b.bpm || 120));
}

/** Parses the contents of a track's ANLZ .DAT and (optionally) .EXT files. */
export function parseAnlz(dat: Buffer | null, ext: Buffer | null): AnlzData {
  const result: AnlzData = { beats: [], mood: null, phrases: [], waveform: [] };
  for (const buf of [dat, ext]) {
    if (!buf) continue;
    for (const t of anlzTags(buf)) {
      try {
        if (t.type === 'PQTZ' && !result.beats.length) result.beats = parsePQTZ(buf, t.start);
        else if (t.type === 'PWAV' && !result.waveform.length) result.waveform = parsePWAV(buf, t.start);
        else if (t.type === 'PSSI' && !result.phrases.length) {
          const p = parsePSSI(buf, t.start, t.lenTag);
          result.mood = p.mood;
          const labels = p.mood ? PHRASE_LABELS[p.mood] : {};
          result.phrases = p.entries.map((e, i) => ({
            label: labels[e.kind] ?? `Phrase ${e.kind}`,
            startBeat: e.beat,
            endBeat: p.entries[i + 1]?.beat ?? p.endBeat,
            startMs: null,
            endMs: null,
            fill: e.fill,
          }));
        }
      } catch {
        // Ignore malformed tags; partial analysis is better than none.
      }
    }
  }
  for (const ph of result.phrases) {
    ph.startMs = beatToMs(result.beats, ph.startBeat);
    ph.endMs = beatToMs(result.beats, ph.endBeat);
  }
  return result;
}

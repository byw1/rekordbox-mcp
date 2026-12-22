/**
 * Made-up Rekordbox analysis files (.DAT, .EXT, .2EX) for sample tracks: a
 * steady beat grid, a believable song structure, waveforms that follow it and
 * the track's cues. Same tag layouts as the real files, so everything that
 * reads analysis (waveforms, phrases, mix points, "sounds like") works on them.
 *
 * Format reference: https://djl-analysis.deepsymmetry.org/rekordbox-export-analysis/anlz.html
 */
import { writeAnlzCues, type AnlzCue } from './anlzcues.js';

export interface SampleAnalysisInput {
  bpm: number;
  lengthSec: number;
  /** 1–10 */
  energy: number;
  /** Typical share of bass and highs, 0–1 (what makes genres sound different) */
  bass: number;
  highs: number;
  cues: AnlzCue[];
  /** Random numbers 0–1 */
  random: () => number;
}

type Section = 'intro' | 'up' | 'chorus' | 'down' | 'outro';

/** Phrase kind codes per mood (1 = high, 2 = mid, 3 = low). */
const KIND: Record<1 | 2 | 3, Record<Section, number>> = {
  1: { intro: 1, up: 2, down: 3, chorus: 5, outro: 6 },
  2: { intro: 1, up: 2, down: 8, chorus: 9, outro: 10 },
  3: { intro: 1, up: 2, down: 8, chorus: 9, outro: 10 },
};
const LEVEL: Record<Section, number> = { intro: 0.5, up: 0.7, chorus: 0.95, down: 0.35, outro: 0.5 };
const BASS: Record<Section, number> = { intro: 0.6, up: 0.8, chorus: 1, down: 0.15, outro: 0.7 };

const PWAV_COLUMNS = 400;
const BAND_COLUMNS = 400;

function tag(type: string, lenHeader: number, body: Buffer, fill: (head: Buffer) => void): Buffer {
  const head = Buffer.alloc(lenHeader);
  head.write(type, 0, 'latin1');
  head.writeUInt32BE(lenHeader, 4);
  head.writeUInt32BE(lenHeader + body.length, 8);
  fill(head);
  return Buffer.concat([head, body]);
}

function file(tags: Buffer[]): Buffer {
  const head = Buffer.alloc(28);
  head.write('PMAI', 0, 'latin1');
  head.writeUInt32BE(28, 4);
  const out = Buffer.concat([head, ...tags]);
  out.writeUInt32BE(out.length, 8);
  return out;
}

const emptyCues = (type: 0 | 1): Buffer => tag('PCOB', 0x18, Buffer.alloc(0), (h) => { h.writeUInt32BE(type, 12); h.writeInt32BE(-1, 20); });
const emptyCues2 = (type: 0 | 1): Buffer => tag('PCO2', 0x14, Buffer.alloc(0), (h) => h.writeUInt32BE(type, 12));

/** Song structure in bars; the drop and breakdown land where the sample cues are. */
function structure(bars: number): Array<{ section: Section; bar: number }> {
  const outro = Math.max(16, Math.floor((bars - 16) / 8) * 8);
  const plan: Array<{ section: Section; bar: number }> = [
    { section: 'intro', bar: 0 },
    { section: 'up', bar: 16 },
    { section: 'chorus', bar: 32 },
    { section: 'down', bar: 64 },
    { section: 'up', bar: 80 },
    { section: 'chorus', bar: 96 },
  ];
  return [...plan.filter((p) => p.bar < outro), { section: 'outro', bar: outro }];
}

export function buildSampleAnalysis(t: SampleAnalysisInput): { dat: Buffer; ext: Buffer; ex2: Buffer } {
  const beatMs = 60_000 / t.bpm;
  const nBeats = Math.floor((t.lengthSec * 1000) / beatMs);
  const sections = structure(Math.floor(nBeats / 4));
  const mood: 1 | 2 | 3 = t.energy >= 7 ? 1 : t.energy >= 4 ? 2 : 3;

  const grid = Buffer.alloc(nBeats * 8);
  for (let i = 0; i < nBeats; i++) {
    grid.writeUInt16BE((i % 4) + 1, i * 8);
    grid.writeUInt16BE(Math.round(t.bpm * 100), i * 8 + 2);
    grid.writeUInt32BE(Math.round(i * beatMs), i * 8 + 4);
  }

  const sectionAt = (share: number): Section => {
    const bar = (share * nBeats) / 4;
    let s: Section = 'intro';
    for (const p of sections) if (p.bar <= bar) s = p.section;
    return s;
  };
  const loud = 0.6 + t.energy * 0.04;
  const wave = Buffer.alloc(PWAV_COLUMNS);
  for (let i = 0; i < PWAV_COLUMNS; i++) {
    const h = LEVEL[sectionAt(i / PWAV_COLUMNS)] * loud * (0.78 + 0.22 * t.random());
    // Low 5 bits: height; high 3 bits: whiteness.
    wave[i] = (3 << 5) | Math.min(31, Math.max(1, Math.round(h * 31)));
  }
  const bands = Buffer.alloc(BAND_COLUMNS * 3);
  for (let i = 0; i < BAND_COLUMNS; i++) {
    const s = sectionAt(i / BAND_COLUMNS);
    const level = LEVEL[s] * loud * (0.8 + 0.2 * t.random());
    const mids = Math.max(0.1, 1 - (t.bass + t.highs) / 2);
    bands[i * 3] = Math.round(255 * Math.min(1, level * mids));
    bands[i * 3 + 1] = Math.round(255 * Math.min(1, level * t.highs));
    bands[i * 3 + 2] = Math.round(255 * Math.min(1, loud * BASS[s] * t.bass * (0.85 + 0.15 * t.random())));
  }

  const entries = Buffer.alloc(sections.length * 24);
  sections.forEach((p, i) => {
    entries.writeUInt16BE(i + 1, i * 24);
    entries.writeUInt16BE(p.bar * 4 + 1, i * 24 + 2);
    entries.writeUInt16BE(KIND[mood][p.section], i * 24 + 4);
  });

  const withCues = (b: Buffer): Buffer => writeAnlzCues(b, t.cues) ?? b;
  return {
    dat: withCues(
      file([
        tag('PQTZ', 24, grid, (h) => { h.writeUInt32BE(0x80000, 16); h.writeUInt32BE(nBeats, 20); }),
        tag('PWAV', 20, wave, (h) => { h.writeUInt32BE(PWAV_COLUMNS, 12); h.writeUInt32BE(0x10000, 16); }),
        emptyCues(1),
        emptyCues(0),
      ]),
    ),
    ext: withCues(
      file([
        emptyCues(1),
        emptyCues(0),
        emptyCues2(1),
        emptyCues2(0),
        tag('PSSI', 32, entries, (h) => {
          h.writeUInt32BE(24, 12);
          h.writeUInt16BE(sections.length, 16);
          h.writeUInt16BE(mood, 18);
          h.writeUInt16BE(nBeats + 1, 26);
        }),
      ]),
    ),
    ex2: file([tag('PWV6', 20, bands, (h) => { h.writeUInt32BE(3, 12); h.writeUInt32BE(BAND_COLUMNS, 16); })]),
  };
}

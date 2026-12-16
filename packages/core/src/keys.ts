/**
 * Musical key helpers: parse whatever Rekordbox stored (classic "F#m", "Dbm",
 * Camelot "8A", Open Key "1m") into a Camelot position, and score harmonic
 * compatibility between two keys.
 */

export interface CamelotKey {
  /** 1–12 */
  number: number;
  /** A = minor, B = major */
  letter: 'A' | 'B';
}

const NOTE_TO_PC: Record<string, number> = {
  C: 0, 'B#': 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, FB: 4, F: 5, 'E#': 5,
  'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11, CB: 11,
};

// Camelot number for each pitch class: [minor, major]
const MINOR_PC_TO_CAMELOT = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
const MAJOR_PC_TO_CAMELOT = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];

const CAMELOT_TO_NAME: Record<string, string> = {
  '1A': 'A♭m', '2A': 'E♭m', '3A': 'B♭m', '4A': 'Fm', '5A': 'Cm', '6A': 'Gm',
  '7A': 'Dm', '8A': 'Am', '9A': 'Em', '10A': 'Bm', '11A': 'F♯m', '12A': 'D♭m',
  '1B': 'B', '2B': 'F♯', '3B': 'D♭', '4B': 'A♭', '5B': 'E♭', '6B': 'B♭',
  '7B': 'F', '8B': 'C', '9B': 'G', '10B': 'D', '11B': 'A', '12B': 'E',
};

export function parseKey(raw: string | null | undefined): CamelotKey | null {
  if (!raw) return null;
  const s = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (!s) return null;

  // Camelot: 1A–12B
  let m = /^(1[0-2]|[1-9])\s*([ABab])$/.exec(s);
  if (m) return { number: Number(m[1]), letter: m[2]!.toUpperCase() as 'A' | 'B' };

  // Open Key: 1m–12m / 1d–12d
  m = /^(1[0-2]|[1-9])\s*([mdMD])$/.exec(s);
  if (m) {
    const open = Number(m[1]);
    const number = ((open + 6) % 12) + 1;
    return { number, letter: m[2]!.toLowerCase() === 'm' ? 'A' : 'B' };
  }

  // Classic: note + accidental + optional minor marker
  m = /^([A-Ga-g])([#b]?)\s*(m|min|minor|maj|major)?$/.exec(s);
  if (m) {
    const note = (m[1]!.toUpperCase() + (m[2] ?? '')).toUpperCase();
    const pc = NOTE_TO_PC[note];
    if (pc === undefined) return null;
    const minor = m[3] !== undefined && m[3].toLowerCase().startsWith('m') && !m[3].toLowerCase().startsWith('maj');
    return minor
      ? { number: MINOR_PC_TO_CAMELOT[pc]!, letter: 'A' }
      : { number: MAJOR_PC_TO_CAMELOT[pc]!, letter: 'B' };
  }
  return null;
}

export function camelotCode(k: CamelotKey | null): string | null {
  return k ? `${k.number}${k.letter}` : null;
}

export function keyName(k: CamelotKey | null): string | null {
  return k ? CAMELOT_TO_NAME[`${k.number}${k.letter}`] ?? null : null;
}

function wrap(n: number): number {
  return ((((n - 1) % 12) + 12) % 12) + 1;
}

export type HarmonicMove = 'same' | 'adjacent' | 'relative' | 'energy-boost' | 'diagonal' | 'clash';

/** Describes the move from key `a` to key `b`, the way DJs talk about it. */
export function harmonicMove(a: CamelotKey | null, b: CamelotKey | null): HarmonicMove | null {
  if (!a || !b) return null;
  if (a.number === b.number && a.letter === b.letter) return 'same';
  if (a.letter === b.letter && (wrap(a.number + 1) === b.number || wrap(a.number - 1) === b.number)) return 'adjacent';
  if (a.number === b.number) return 'relative';
  if (a.letter === b.letter && (wrap(a.number + 2) === b.number || wrap(a.number + 7) === b.number)) return 'energy-boost';
  if (a.letter !== b.letter && (wrap(a.number + 1) === b.number || wrap(a.number - 1) === b.number)) return 'diagonal';
  return 'clash';
}

/** 0–1 harmonic compatibility score. */
export function harmonicScore(a: CamelotKey | null, b: CamelotKey | null): number {
  switch (harmonicMove(a, b)) {
    case 'same': return 1;
    case 'adjacent': return 0.9;
    case 'relative': return 0.85;
    case 'energy-boost': return 0.6;
    case 'diagonal': return 0.5;
    case 'clash': return 0;
    default: return 0.3; // unknown key
  }
}

/** All keys that mix well from `k` (same, ±1, relative). */
export function compatibleKeys(k: CamelotKey): CamelotKey[] {
  const other = k.letter === 'A' ? 'B' : 'A';
  return [
    k,
    { number: wrap(k.number + 1), letter: k.letter },
    { number: wrap(k.number - 1), letter: k.letter },
    { number: k.number, letter: other },
  ];
}

/**
 * Tempo distance in percent between two BPMs, allowing half/double time.
 * Returns the smallest pitch change (in %) needed to beat-match.
 */
export function tempoDistance(a: number, b: number): number {
  if (!a || !b) return Infinity;
  const candidates = [b, b * 2, b / 2];
  let best = Infinity;
  for (const c of candidates) best = Math.min(best, Math.abs(c - a) / a * 100);
  return best;
}

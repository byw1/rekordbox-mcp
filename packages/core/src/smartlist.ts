/**
 * Evaluates Rekordbox smart playlists (djmdPlaylist.SmartList XML) against the
 * in-memory track index. Semantics follow pyrekordbox's smartlist module (MIT).
 */

export interface SmartCondition {
  property: string;
  operator: number;
  unit: string;
  left: string;
  right: string;
}

export interface SmartListDef {
  matchAll: boolean;
  conditions: SmartCondition[];
}

/** Track fields a smart playlist can test. */
export interface SmartFields {
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  originalArtist: string;
  composer: string;
  remixer: string;
  genre: string;
  label: string;
  key: string;
  comment: string;
  fileName: string;
  /** BPM ×100, as stored */
  bpm100: number;
  rating: number;
  playCount: number;
  durationSec: number;
  year: number;
  colorId: string;
  myTagIds: string[];
  stockDate: string | null;
  createdAt: string | null;
  releaseDate: string | null;
}

function decode(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) out[m[1]!] = decode(m[2]!);
  return out;
}

export function parseSmartList(xml: string | null | undefined): SmartListDef | null {
  if (!xml) return null;
  const node = /<NODE\b[^>]*>/i.exec(xml);
  if (!node) return null;
  const root = attrs(node[0]);
  const conditions: SmartCondition[] = [];
  for (const m of xml.matchAll(/<CONDITION\b[^>]*\/?>/gi)) {
    const a = attrs(m[0]);
    conditions.push({
      property: a.PropertyName ?? '',
      operator: Number(a.Operator ?? 0),
      unit: a.ValueUnit ?? '',
      left: a.ValueLeft ?? '',
      right: a.ValueRight ?? '',
    });
  }
  return { matchAll: Number(root.LogicalOperator ?? 1) !== 2, conditions };
}

const STRING_PROPS: Record<string, keyof SmartFields> = {
  artist: 'artist', album: 'album', albumArtist: 'albumArtist', originalArtist: 'originalArtist',
  comments: 'comment', producer: 'composer', fileName: 'fileName', genre: 'genre', key: 'key',
  label: 'label', remixedBy: 'remixer', name: 'title',
};
const NUMBER_PROPS: Record<string, keyof SmartFields> = {
  bpm: 'bpm100', counter: 'playCount', rating: 'rating', duration: 'durationSec', year: 'year',
};
const DATE_PROPS: Record<string, keyof SmartFields> = {
  stockDate: 'stockDate', dateCreated: 'createdAt', dateReleased: 'releaseDate',
};

function daysAgo(n: number, unit: string): string | null {
  if (!Number.isFinite(n) || Math.abs(n) > 1_000_000) return null;
  const d = new Date();
  if (unit === 'month') d.setMonth(d.getMonth() - n);
  else d.setDate(d.getDate() - n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function testCondition(c: SmartCondition, t: SmartFields): boolean {
  const op = c.operator;
  if (c.property in STRING_PROPS) {
    const v = String(t[STRING_PROPS[c.property]!] ?? '').toLowerCase();
    const x = c.left.toLowerCase();
    switch (op) {
      case 1: return v === x;
      case 2: return v !== x;
      case 8: return v.includes(x);
      case 9: return !v.includes(x);
      case 10: return v.startsWith(x);
      case 11: return v.endsWith(x);
      default: return false;
    }
  }
  if (c.property in NUMBER_PROPS) {
    const v = Number(t[NUMBER_PROPS[c.property]!] ?? 0);
    const a = Number(c.left);
    const b = Number(c.right);
    switch (op) {
      case 1: return v === a;
      case 2: return v !== a;
      case 3: return v > a;
      case 4: return v < a;
      case 5: return v >= Math.min(a, b) && v <= Math.max(a, b);
      default: return false;
    }
  }
  if (c.property in DATE_PROPS) {
    const v = (t[DATE_PROPS[c.property]!] as string | null) ?? '';
    if (!v) return false;
    const d = v.slice(0, 10);
    switch (op) {
      case 1: return d === c.left;
      case 2: return d !== c.left;
      case 3: return d > c.left;
      case 4: return d < c.left;
      case 5: return d >= c.left && d <= c.right;
      case 6: { const since = daysAgo(Number(c.left), c.unit); return since !== null && d >= since; }
      case 7: { const since = daysAgo(Number(c.left), c.unit); return since !== null && d < since; }
      default: return false;
    }
  }
  if (c.property === 'grouping') {
    return op === 2 ? t.colorId !== c.left : t.colorId === c.left;
  }
  if (c.property === 'myTag') {
    let id = Number(c.left);
    if (id < 0) id += 2 ** 32;
    const has = t.myTagIds.includes(String(id));
    return op === 9 ? !has : has;
  }
  return true; // unknown property: don't exclude
}

export function matchesSmartList(def: SmartListDef, t: SmartFields): boolean {
  if (!def.conditions.length) return false;
  return def.matchAll ? def.conditions.every((c) => testCondition(c, t)) : def.conditions.some((c) => testCondition(c, t));
}

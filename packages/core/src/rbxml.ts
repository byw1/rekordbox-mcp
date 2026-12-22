/**
 * Rekordbox XML ("rekordbox.xml", DJ_PLAYLISTS v1.0.0) export and import.
 *
 * Export is always safe: it writes a separate file that Rekordbox can show in
 * its "rekordbox xml" sidebar (Preferences → Advanced → Database → rekordbox xml),
 * even while Rekordbox is running. Import reads such a file (from Rekordbox,
 * another DJ app or a backup) and turns its playlists into edit operations for
 * the safe-write pipeline, matching tracks to the library by file path, then by
 * artist + title.
 */
import { XMLParser } from 'fast-xml-parser';
import type { EditOp } from './edits.js';
import type { Cue, PlaylistNode, RekordboxLibrary, Track } from './library.js';

const COLOURS: Record<string, string> = {
  pink: '0xFF007F',
  red: '0xFF0000',
  orange: '0xFFA500',
  yellow: '0xFFFF00',
  green: '0x00FF00',
  aqua: '0x25FDE9',
  blue: '0x0000FF',
  purple: '0x660099',
};

const KINDS: Record<string, string> = { '0': 'MP3 File', '1': 'MP3 File', '4': 'M4A File', '5': 'FLAC File', '11': 'WAV File', '12': 'AIFF File' };
const HOT = 'ABCDEFGH';

/** Escapes a value for an XML attribute; characters XML 1.0 can't hold are dropped. */
export function xmlEscape(s: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

const x = xmlEscape;

/** Replaces lone UTF-16 surrogates (which encodeURIComponent rejects) with U+FFFD. */
function wellFormed(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

/** File path → Rekordbox XML Location URI. */
export function pathToLocation(path: string): string {
  const p = path.replace(/\\/g, '/');
  const parts = p.split('/').map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(wellFormed(seg))));
  const joined = parts.join('/');
  return `file://localhost${joined.startsWith('/') ? '' : '/'}${joined}`;
}

/** Rekordbox XML Location URI → file path. */
export function locationToPath(loc: string): string {
  let p = loc.replace(/^file:\/\/(localhost)?/i, '');
  try {
    p = decodeURIComponent(p);
  } catch {
    // leave undecoded
  }
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1); // /C:/Music → C:/Music
  return p;
}

function cueMarks(cues: Cue[]): string {
  return cues
    .map((c) => {
      const num = c.kind === 'hot' && c.slot ? HOT.indexOf(c.slot) : -1;
      const start = (c.timeMs / 1000).toFixed(3);
      const loop = c.loopEndMs ? ` End="${(c.loopEndMs / 1000).toFixed(3)}"` : '';
      return `      <POSITION_MARK Name="${x(c.comment)}" Type="${c.loopEndMs ? 4 : 0}" Start="${start}"${loop} Num="${num}"/>`;
    })
    .join('\n');
}

function trackXml(t: Track, cues: Cue[], grid: XmlTempo[] = []): string {
  const attrs: Array<[string, unknown]> = [
    ['TrackID', t.id],
    ['Name', t.title],
    ['Artist', t.artist],
    ['Album', t.album],
    ['Genre', t.genre],
    ['Kind', KINDS[t.fileType] ?? ''],
    ['TotalTime', Math.round(t.durationSec)],
    ['Year', t.year ?? ''],
    ['AverageBpm', t.bpm ? t.bpm.toFixed(2) : '0.00'],
    ['DateAdded', t.dateAdded ?? ''],
    ['BitRate', t.bitrate || ''],
    ['Comments', t.comment],
    ['PlayCount', t.playCount],
    ['Rating', [0, 51, 102, 153, 204, 255][t.rating] ?? 0],
    ['Location', pathToLocation(t.path)],
    ['Remixer', t.remixer],
    ['Tonality', t.key],
    ['Label', t.label],
  ];
  const colour = t.color ? COLOURS[t.color.toLowerCase()] : undefined;
  if (colour) attrs.push(['Colour', colour]);
  const head = `    <TRACK ${attrs.map(([k, v]) => `${k}="${x(v)}"`).join(' ')}`;
  const tempo = grid.map((g) => `      <TEMPO Inizio="${(g.timeMs / 1000).toFixed(3)}" Bpm="${g.bpm.toFixed(2)}" Metro="4/4" Battito="${g.beat}"/>`).join('\n');
  const marks = [tempo, cueMarks(cues)].filter(Boolean).join('\n');
  return marks ? `${head}>\n${marks}\n    </TRACK>` : `${head}/>`;
}

/** A point on the beat grid where the tempo starts or changes. */
export interface XmlTempo {
  timeMs: number;
  bpm: number;
  /** 1–4 position in the bar */
  beat: number;
}

/** Shortens a beat grid to the points where its tempo changes. */
export function gridToTempo(beats: Array<{ beat: number; bpm: number; timeMs: number }>): XmlTempo[] {
  return beats.filter((b, i) => b.bpm > 0 && (i === 0 || b.bpm !== beats[i - 1]!.bpm)).map(({ timeMs, bpm, beat }) => ({ timeMs, bpm, beat }));
}

export interface XmlExportOptions {
  /** Beat grids to include, by track id (other apps then don't have to analyse the tracks again) */
  grids?: Map<string, XmlTempo[]>;
  /** Only these playlists/folders (ids). Default: every playlist. */
  playlistIds?: string[];
  /** Include hot/memory cues as POSITION_MARKs (default true). */
  cues?: boolean;
}

/** Builds a Rekordbox XML document for the library or some of its playlists. */
export function exportRekordboxXml(lib: RekordboxLibrary, opts: XmlExportOptions = {}): { xml: string; tracks: number; playlists: number } {
  const all = lib.playlists();
  let roots: PlaylistNode[];
  if (opts.playlistIds?.length) {
    const want = new Set(opts.playlistIds);
    const pick = (nodes: PlaylistNode[]): PlaylistNode[] => nodes.flatMap((n) => (want.has(n.id) ? [n] : pick(n.children ?? [])));
    roots = pick(all);
  } else {
    roots = all;
  }
  const trackIds = new Set<string>();
  let playlists = 0;
  const nodeXml = (n: PlaylistNode, depth: number): string => {
    const pad = '  '.repeat(depth + 2);
    if (n.kind === 'folder') {
      const kids = (n.children ?? []).filter((c) => c.kind !== 'smart');
      return `${pad}<NODE Type="0" Name="${x(n.name)}" Count="${kids.length}">\n${kids.map((c) => nodeXml(c, depth + 1)).join('\n')}${kids.length ? '\n' : ''}${pad}</NODE>`;
    }
    playlists++;
    const tracks = lib.playlistTracks(n.id);
    for (const t of tracks) trackIds.add(t.id);
    const rows = tracks.map((t) => `${pad}  <TRACK Key="${x(t.id)}"/>`).join('\n');
    return `${pad}<NODE Name="${x(n.name)}" Type="1" KeyType="0" Entries="${tracks.length}">${rows ? `\n${rows}\n${pad}` : ''}</NODE>`;
  };
  const top = roots.filter((n) => n.kind !== 'smart');
  const body = top.map((n) => nodeXml(n, 0)).join('\n');
  if (!opts.playlistIds?.length) for (const t of lib.tracks) if (!t.isSample) trackIds.add(t.id);
  const tracks = [...trackIds].map((id) => lib.track(id)).filter((t): t is Track => !!t);
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<DJ_PLAYLISTS Version="1.0.0">',
    '  <PRODUCT Name="Rekordbox Companion" Version="0.2.0" Company=""/>',
    `  <COLLECTION Entries="${tracks.length}">`,
    ...tracks.map((t) => trackXml(t, opts.cues === false ? [] : lib.cues(t.id), opts.grids?.get(t.id))),
    '  </COLLECTION>',
    '  <PLAYLISTS>',
    `    <NODE Type="0" Name="ROOT" Count="${top.length}">`,
    body,
    '    </NODE>',
    '  </PLAYLISTS>',
    '</DJ_PLAYLISTS>',
    '',
  ].join('\n');
  return { xml, tracks: tracks.length, playlists };
}

// ------------------------------------------------------------------- import

export interface XmlTrack {
  key: string;
  title: string;
  artist: string;
  path: string;
}

export interface XmlNode {
  name: string;
  kind: 'folder' | 'playlist';
  children: XmlNode[];
  tracks: XmlTrack[];
}

export interface ParsedXml {
  product: string | null;
  collection: number;
  root: XmlNode;
}

type El = Record<string, unknown>;
const arr = (v: unknown): El[] => (v === undefined || v === null ? [] : Array.isArray(v) ? (v as El[]) : [v as El]);

/** Parses a Rekordbox XML document. */
export function parseRekordboxXml(text: string): ParsedXml {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, isArray: (name) => name === 'TRACK' || name === 'NODE' || name === 'POSITION_MARK' });
  const doc = parser.parse(text) as El;
  const dj = doc.DJ_PLAYLISTS as El | undefined;
  if (!dj) throw new Error('This is not a Rekordbox XML file (no DJ_PLAYLISTS element).');
  const product = (dj.PRODUCT as El | undefined)?.Name;
  const coll = arr((dj.COLLECTION as El | undefined)?.TRACK);
  const byId = new Map<string, XmlTrack>();
  const byLoc = new Map<string, XmlTrack>();
  for (const t of coll) {
    const tr: XmlTrack = { key: String(t.TrackID ?? ''), title: String(t.Name ?? ''), artist: String(t.Artist ?? ''), path: t.Location ? locationToPath(String(t.Location)) : '' };
    if (tr.key) byId.set(tr.key, tr);
    if (t.Location) byLoc.set(String(t.Location), tr);
  }
  const walk = (n: El): XmlNode => {
    const isPlaylist = String(n.Type) === '1';
    const node: XmlNode = { name: String(n.Name ?? ''), kind: isPlaylist ? 'playlist' : 'folder', children: [], tracks: [] };
    if (isPlaylist) {
      const byLocation = String(n.KeyType ?? '0') === '1';
      for (const ref of arr(n.TRACK)) {
        const key = String(ref.Key ?? '');
        const hit = byLocation ? byLoc.get(key) ?? { key, title: '', artist: '', path: locationToPath(key) } : byId.get(key);
        if (hit) node.tracks.push(hit);
      }
    } else {
      node.children = arr(n.NODE).map(walk);
    }
    return node;
  };
  const rootEl = arr((dj.PLAYLISTS as El | undefined)?.NODE)[0];
  const root = rootEl ? walk(rootEl) : { name: 'ROOT', kind: 'folder' as const, children: [], tracks: [] };
  return { product: product ? String(product) : null, collection: coll.length, root };
}

export interface XmlImportPlan {
  ops: EditOp[];
  playlists: number;
  matched: number;
  unmatched: Array<{ playlist: string; artist: string; title: string; path: string }>;
}

const norm = (s: string): string => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Turns the playlists of a parsed XML file into edit operations. Everything is
 * created inside a new folder (`folderName`), so nothing existing is touched.
 * `only` limits the import to playlists/folders with these names.
 */
export function planXmlImport(parsed: ParsedXml, lib: RekordboxLibrary, opts: { folderName?: string; only?: string[] } = {}): XmlImportPlan {
  const byPath = new Map<string, string>();
  const byPathCi = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const t of lib.tracks) {
    if (t.path) {
      const p = t.path.replace(/\\/g, '/');
      byPath.set(p, t.id);
      byPathCi.set(p.toLowerCase(), t.id);
    }
    if (t.title) byName.set(`${norm(t.artist)}|${norm(t.title)}`, t.id);
  }
  const match = (t: XmlTrack): string | undefined => {
    const p = t.path.replace(/\\/g, '/');
    return byPath.get(p) ?? byPathCi.get(p.toLowerCase()) ?? (t.title ? byName.get(`${norm(t.artist)}|${norm(t.title)}`) : undefined);
  };

  const only = opts.only?.length ? new Set(opts.only.map(norm)) : null;
  const ops: EditOp[] = [];
  const unmatched: XmlImportPlan['unmatched'] = [];
  let playlists = 0;
  let matched = 0;
  let refN = 0;
  const folderRef = `xml-${++refN}`;
  ops.push({ op: 'createPlaylist', name: opts.folderName ?? `Imported ${new Date().toISOString().slice(0, 10)}`, folder: true, ref: folderRef });

  const visit = (n: XmlNode, parentRef: string, inherited: boolean): void => {
    const sel = inherited || !only || only.has(norm(n.name));
    if (n.kind === 'folder') {
      let ref = parentRef;
      if (sel) {
        ref = `xml-${++refN}`;
        ops.push({ op: 'createPlaylist', name: n.name || 'Folder', folder: true, parent: parentRef, ref });
      }
      for (const c of n.children) visit(c, ref, sel && !!only);
      return;
    }
    if (!sel) return;
    const ids: string[] = [];
    for (const t of n.tracks) {
      const id = match(t);
      if (id) {
        ids.push(id);
        matched++;
      } else unmatched.push({ playlist: n.name, artist: t.artist, title: t.title, path: t.path });
    }
    playlists++;
    ops.push({ op: 'createPlaylist', name: n.name || 'Playlist', parent: parentRef, ...(ids.length ? { trackIds: ids } : {}) });
  };
  for (const c of parsed.root.children) visit(c, folderRef, false);
  return { ops, playlists, matched, unmatched };
}

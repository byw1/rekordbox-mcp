/**
 * Traktor collections (collection.nml): reading one, and writing an NML file
 * Traktor can import. Layout checked against Traktor 2/3 files and Mixxx's
 * reader; cue types: 0 cue, 1 fade in, 2 fade out, 3 load, 4 grid, 5 loop.
 */
import { XMLParser } from 'fast-xml-parser';
import { readdirSync, realpathSync } from 'node:fs';
import type { Cue, PlaylistNode, RekordboxLibrary, Track } from '../library.js';
import { parseKey } from '../keys.js';
import { xmlEscape as x, type XmlTempo } from '../rbxml.js';
import { ConvertError, toForeignCues, type ForeignCue, type ForeignLibrary, type ForeignPlaylist, type ForeignTrack } from './model.js';

type El = Record<string, unknown>;
const arr = (v: unknown): El[] => (Array.isArray(v) ? (v as El[]) : v && typeof v === 'object' ? [v as El] : []);
const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Traktor writes folders as "/:Users/:me/:Music/:"; names keep any other colon. */
const fromDir = (d: string): string => d.replace(/\/:/g, '/');

/** Traktor's volume + folder + file as a path on this computer. */
export function traktorPath(volume: string, dir: string, file: string, os: NodeJS.Platform = process.platform): string {
  const p = fromDir(dir) + file;
  if (/^[A-Za-z]:$/.test(volume)) return `${volume}${p}`;
  // On a Mac the start-up disk is a volume too; every other one is under /Volumes.
  if (os === 'darwin' && volume && volume !== bootVolume(os) && !/^\/(Users|Volumes)\//.test(p)) return `/Volumes/${volume}${p}`;
  return p;
}

let bootName: string | null = null;
/** The Mac start-up disk's name ("Macintosh HD" unless the owner renamed it). */
export function bootVolume(os: NodeJS.Platform = process.platform): string {
  if (os !== 'darwin') return 'Macintosh HD';
  if (bootName) return bootName;
  try {
    bootName = readdirSync('/Volumes').find((v) => {
      try {
        return realpathSync(`/Volumes/${v}`) === '/';
      } catch {
        return false;
      }
    }) ?? null;
  } catch {
    // not readable: use the default name
  }
  return (bootName ??= 'Macintosh HD');
}

const KEY_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const traktorKeyName = (v: number): string => (v >= 0 && v < 24 ? `${KEY_NAMES[v % 12]}${v >= 12 ? 'm' : ''}` : '');
const CAMELOT_TO_TRAKTOR = new Map<string, number>(Array.from({ length: 24 }, (_, v) => {
  const k = parseKey(traktorKeyName(v))!;
  return [`${k.number}${k.letter}`, v];
}));

export function parseTraktorNml(text: string, source = 'collection.nml', os: NodeJS.Platform = process.platform): ForeignLibrary {
  const lists = new Set(['ENTRY', 'NODE', 'CUE_V2']);
  let doc: El;
  try {
    doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, isArray: (name) => lists.has(name) }).parse(text) as El;
  } catch {
    throw new ConvertError("That Traktor file is damaged and couldn't be read.");
  }
  const nml = doc.NML as El | undefined;
  if (!nml) throw new ConvertError('This is not a Traktor collection (no NML element).');
  const tracks: ForeignTrack[] = [];
  const seen = new Set<string>();
  for (const e of arr((nml.COLLECTION as El | undefined)?.ENTRY)) {
    const loc = arr(e.LOCATION)[0];
    if (!loc) continue;
    const key = `${str(loc.VOLUME)}${str(loc.DIR)}${str(loc.FILE)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const info = arr(e.INFO)[0] ?? {};
    const cues: ForeignCue[] = [];
    for (const c of arr(e.CUE_V2)) {
      const type = num(c.TYPE);
      const hot = num(c.HOTCUE ?? -1);
      // Grid markers and fade/load markers without a pad are Traktor's own bookkeeping.
      if (hot < 0 && type !== 0 && type !== 5) continue;
      const start = num(c.START);
      if (start < 0) continue;
      const len = num(c.LEN);
      const name = str(c.NAME);
      cues.push({ pad: hot >= 0 && hot < 8 ? hot : null, timeMs: start, loopEndMs: type === 5 && len > 0 ? start + len : null, name: name === 'n.n.' || name === 'AutoGrid' ? '' : name });
    }
    const year = num(/^(\d{4})/.exec(str(info.RELEASE_DATE))?.[1]);
    tracks.push({
      key,
      path: traktorPath(str(loc.VOLUME), str(loc.DIR), str(loc.FILE), os),
      title: str(e.TITLE),
      artist: str(e.ARTIST),
      album: str(arr(e.ALBUM)[0]?.TITLE),
      genre: str(info.GENRE),
      comment: str(info.COMMENT),
      label: str(info.LABEL),
      year: year || null,
      rating: Math.min(5, Math.round(num(info.RANKING) / 51)),
      bpm: num(arr(e.TEMPO)[0]?.BPM),
      musicalKey: arr(e.MUSICAL_KEY)[0] ? traktorKeyName(num(arr(e.MUSICAL_KEY)[0]!.VALUE)) : str(info.KEY),
      durationSec: num(info.PLAYTIME_FLOAT) || num(info.PLAYTIME),
      cues,
    });
  }
  const walk = (n: El): ForeignPlaylist[] => {
    const name = str(n.NAME);
    if (str(n.TYPE) === 'PLAYLIST') {
      // Traktor keeps its history and preparation lists as hidden playlists.
      if (/^_(LOOPS|RECORDINGS)$/.test(name)) return [];
      const entries = arr(arr(n.PLAYLIST)[0]?.ENTRY);
      return [{ name, children: [], tracks: entries.map((e) => arr(e.PRIMARYKEY)[0]).filter((k): k is El => !!k && str(k.TYPE) === 'TRACK').map((k) => str(k.KEY)) }];
    }
    if (str(n.TYPE) !== 'FOLDER') return [];
    const children = arr(arr(n.SUBNODES)[0]?.NODE).flatMap(walk);
    return name === '$ROOT' ? children : [{ name, children, tracks: null }];
  };
  const playlists = arr((nml.PLAYLISTS as El | undefined)?.NODE).flatMap(walk);
  return { app: 'traktor', source, tracks, playlists, notes: [] };
}

/** A path as Traktor stores it. */
export function traktorLocation(path: string, boot = bootVolume()): { volume: string; dir: string; file: string } {
  let p = path.replace(/\\/g, '/');
  let volume = boot;
  const win = /^([A-Za-z]:)(\/.*)$/.exec(p);
  const vol = /^\/Volumes\/([^/]+)(\/.*)$/.exec(p);
  if (win) [volume, p] = [win[1]!.toUpperCase(), win[2]!];
  else if (vol) [volume, p] = [vol[1]!, vol[2]!];
  const parts = p.split('/').filter(Boolean);
  const file = parts.pop() ?? '';
  return { volume, dir: `/:${parts.map((s) => `${s}/:`).join('')}`, file };
}

export interface NmlExport {
  tracks: Track[];
  playlists: PlaylistNode[];
  cues: (id: string) => Cue[];
  grids: Map<string, XmlTempo[]>;
  lib: RekordboxLibrary;
}

const f6 = (n: number): string => n.toFixed(6);

/** Builds an NML file with the given tracks and playlists. */
export function buildTraktorNml(e: NmlExport, boot = bootVolume()): { nml: string; memoryCuesAsPlain: number } {
  const keys = new Map<string, string>();
  let plain = 0;
  const entries = e.tracks.map((t) => {
    const loc = traktorLocation(t.path, boot);
    keys.set(t.id, `${loc.volume}${loc.dir}${loc.file}`);
    const cue = (name: string, type: number, start: number, len: number, hot: number, order: number): string =>
      `<CUE_V2 NAME="${x(name)}" DISPL_ORDER="${order}" TYPE="${type}" START="${f6(start)}" LEN="${f6(len)}" REPEATS="-1" HOTCUE="${hot}"></CUE_V2>`;
    const marks: string[] = [];
    const first = e.grids.get(t.id)?.[0];
    // Traktor uses one tempo per track, anchored on a grid marker.
    if (first) marks.push(cue('AutoGrid', 4, first.timeMs, 0, -1, 0));
    for (const c of toForeignCues(e.cues(t.id))) {
      if (c.pad === null) plain++;
      marks.push(cue(c.name || 'n.n.', c.loopEndMs ? 5 : 0, c.timeMs, c.loopEndMs ? c.loopEndMs - c.timeMs : 0, c.pad ?? -1, 0));
    }
    const k = parseKey(t.key);
    const value = k ? CAMELOT_TO_TRAKTOR.get(`${k.number}${k.letter}`) : undefined;
    const info: Array<[string, unknown]> = [
      ['BITRATE', t.bitrate ? t.bitrate * 1000 : ''], ['GENRE', t.genre], ['LABEL', t.label], ['COMMENT', t.comment], ['KEY', t.key],
      ['PLAYTIME', Math.round(t.durationSec)], ['PLAYTIME_FLOAT', f6(t.durationSec)], ['RANKING', t.rating ? t.rating * 51 : ''], ['RELEASE_DATE', t.year ? `${t.year}/1/1` : ''],
    ];
    const attrs = (list: Array<[string, unknown]>): string => list.filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([a, v]) => ` ${a}="${x(v)}"`).join('');
    const bpm = first?.bpm || t.bpm;
    return [
      `<ENTRY TITLE="${x(t.title)}" ARTIST="${x(t.artist)}">`,
      `<LOCATION DIR="${x(loc.dir)}" FILE="${x(loc.file)}" VOLUME="${x(loc.volume)}" VOLUMEID="${x(loc.volume)}"></LOCATION>`,
      ...(t.album ? [`<ALBUM TITLE="${x(t.album)}"></ALBUM>`] : []),
      '<MODIFICATION_INFO AUTHOR_TYPE="user"></MODIFICATION_INFO>',
      `<INFO${attrs(info)}></INFO>`,
      ...(bpm ? [`<TEMPO BPM="${f6(bpm)}" BPM_QUALITY="100.000000"></TEMPO>`] : []),
      ...(value !== undefined ? [`<MUSICAL_KEY VALUE="${value}"></MUSICAL_KEY>`] : []),
      ...marks,
      '</ENTRY>',
    ].join('\n');
  });
  const uuid = (id: string): string => Buffer.from(`rbc${id}`).toString('hex').padEnd(32, '0').slice(0, 32);
  const node = (n: PlaylistNode): string => {
    if (n.kind === 'folder') {
      const kids = n.children ?? [];
      return `<NODE TYPE="FOLDER" NAME="${x(n.name)}"><SUBNODES COUNT="${kids.length}">\n${kids.map(node).join('\n')}\n</SUBNODES></NODE>`;
    }
    const rows = e.lib.playlistTracks(n.id).map((t) => keys.get(t.id)).filter((k): k is string => !!k);
    return `<NODE TYPE="PLAYLIST" NAME="${x(n.name)}"><PLAYLIST ENTRIES="${rows.length}" TYPE="LIST" UUID="${uuid(n.id)}">\n${rows.map((k) => `<ENTRY><PRIMARYKEY TYPE="TRACK" KEY="${x(k)}"></PRIMARYKEY></ENTRY>`).join('\n')}\n</PLAYLIST></NODE>`;
  };
  const nml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>',
    '<NML VERSION="19"><HEAD COMPANY="www.native-instruments.com" PROGRAM="Traktor"></HEAD>',
    '<MUSICFOLDERS></MUSICFOLDERS>',
    `<COLLECTION ENTRIES="${entries.length}">`,
    ...entries,
    '</COLLECTION>',
    '<SETS ENTRIES="0"></SETS>',
    `<PLAYLISTS><NODE TYPE="FOLDER" NAME="$ROOT"><SUBNODES COUNT="${e.playlists.length}">`,
    ...e.playlists.map(node),
    '</SUBNODES></NODE></PLAYLISTS>',
    '</NML>',
    '',
  ].join('\n');
  return { nml, memoryCuesAsPlain: plain };
}

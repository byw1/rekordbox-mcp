/**
 * Opens a USB stick or SD card (the export CDJs play from) as if it were a
 * normal library, so every read-only feature works without the computer that
 * made it. What the stick doesn't carry stays empty: play history dates, My
 * Tags, colours. Cues are read per track, from the analysis files.
 */
import { dirname, join } from 'node:path';
import type { PlaylistNode, Track } from './library.js';
import { dateOnly, normalise, SNAPSHOT_FORMAT, type FileStamp, type LibrarySnapshot } from './engine.js';
import { parseExportPdb, type DeviceTrack } from './pdb.js';

export function isDeviceExport(dbPath: string): boolean {
  return /[\\/]export\.pdb$/i.test(dbPath);
}

function toTrack(d: DeviceTrack, root: string): Track {
  const dateAdded = dateOnly(d.dateAdded);
  const t: Track = {
    id: d.id,
    title: d.title || d.filename,
    artist: d.artist,
    album: d.album,
    genre: d.genre,
    label: d.label,
    remixer: d.remixer,
    key: d.key,
    camelot: d.camelot,
    bpm: d.bpm,
    durationSec: d.durationSec,
    rating: d.rating,
    color: null,
    comment: d.comment,
    year: d.year,
    dateAdded,
    playCount: d.playCount,
    path: d.path ? join(root, d.path) : '',
    fileType: '',
    bitrate: d.bitrate,
    myTags: [],
    analysed: !!d.anlzPath,
    isSample: false,
    source: 'local',
    anlzPath: d.anlzPath || null,
    _key: d._key,
    _text: '',
    _smart: {
      title: d.title,
      artist: d.artist,
      album: d.album,
      albumArtist: '',
      originalArtist: '',
      composer: '',
      remixer: d.remixer,
      genre: d.genre,
      label: d.label,
      key: d.key,
      comment: d.comment,
      fileName: d.filename,
      bpm100: Math.round(d.bpm * 100),
      rating: d.rating,
      playCount: d.playCount,
      durationSec: d.durationSec,
      year: d.year ?? 0,
      colorId: '',
      myTagIds: [],
      stockDate: dateAdded,
      createdAt: dateAdded,
      releaseDate: null,
    },
  };
  t._text = normalise([t.title, t.artist, t.album, t.genre, t.label, t.remixer, t.comment].join(' \u0001 '));
  return t;
}

/** Turns export.pdb into the same snapshot a master.db gives. */
export function deviceSnapshot(pdb: Buffer, base: { dbPath: string; stamp: FileStamp }): LibrarySnapshot {
  const t0 = performance.now();
  const data = parseExportPdb(pdb);
  const root = dirname(dirname(dirname(base.dbPath)));
  const tracks = data.tracks.map((d) => toTrack(d, root));
  const ids = new Set(tracks.map((t) => t.id));
  const folders = new Set(data.playlists.filter((p) => p.folder).map((p) => p.id));
  const members = data.playlists.map((p): [string, string[]] => [p.id, p.trackIds.filter((id) => ids.has(id))]);
  const counts = new Map(members.map(([id, list]) => [id, list.length]));
  const playlists = data.playlists.map(
    (p): PlaylistNode => ({ id: p.id, name: p.name, kind: p.folder ? 'folder' : 'playlist', parentId: folders.has(p.parentId) ? p.parentId : null, trackCount: counts.get(p.id) ?? 0 }),
  );
  return {
    format: SNAPSHOT_FORMAT,
    dbPath: base.dbPath,
    stamp: base.stamp,
    dbVersion: null,
    walPages: 0,
    tracks,
    sigs: tracks.map(() => 0),
    playlists,
    playlistMembers: members,
    histories: [],
    historyMembers: [],
    historyLastAt: [],
    cues: [],
    hasHistory: false,
    builtAt: new Date().toISOString(),
    buildMs: Math.round(performance.now() - t0),
  };
}

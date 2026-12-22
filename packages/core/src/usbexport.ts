/**
 * Export sets and playlists to a USB stick or SD card that CDJs/XDJs can
 * play: copies the audio into /Contents, copies each track's analysis files
 * (beat grid, waveforms, cues) into /PIONEER/USBANLZ with their path tag
 * pointed at the copy, and writes /PIONEER/rekordbox/export.pdb.
 *
 * Safety:
 * - Plan first (planUsbExport) and only write when asked (runUsbExport).
 * - Never touches a stick whose library Rekordbox wrote, unless `replace` is
 *   set; then the old database files are moved to PIONEER/rekordbox/backup.
 * - Sticks this module wrote carry a manifest; new playlists are merged into
 *   it, and if Rekordbox changed the stick since, it counts as Rekordbox's.
 * - Never writes inside the Rekordbox library folder.
 * - Audio already on the stick (same path and size) is not copied again.
 */
import { createHash } from 'node:crypto';
import { existsSync, promises as fsp } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { RekordboxLibrary, Track } from './library.js';
import { toLocalPath } from './locate.js';
import { ReadOnlyError, readOnlyFromEnv } from './readonly.js';
import { writeExportPdb, type PdbPlaylistIn, type PdbTrackIn } from './pdbwrite.js';

export const USB_MANIFEST = 'companion-export.json';

export interface UsbPlaylistRequest {
  name: string;
  trackIds: string[];
}

export interface UsbExportOptions {
  /** Drive root (the folder that will hold PIONEER/ and Contents/) */
  root: string;
  playlists: UsbPlaylistRequest[];
  /** Put the playlists in this folder on the stick (created if missing) */
  folder?: string | null;
  /** Allow replacing a library that Rekordbox wrote (old files are backed up) */
  replace?: boolean;
}

export type UsbTrackStatus = 'copy' | 'on-stick' | 'missing-file' | 'streaming';

export interface UsbPlanTrack {
  id: string;
  artist: string;
  title: string;
  status: UsbTrackStatus;
  bytes: number;
  devicePath: string;
  analysed: boolean;
}

export interface UsbExportPlan {
  root: string;
  /** new: empty stick · update: a stick this app wrote · replace: Rekordbox's library gets backed up and replaced · blocked: nothing will be written */
  mode: 'new' | 'update' | 'replace' | 'blocked';
  blocked?: string;
  tracks: UsbPlanTrack[];
  playlists: Array<{ name: string; tracks: number; replaces: boolean }>;
  /** Playlists already on the stick that stay */
  keptPlaylists: string[];
  bytesToCopy: number;
  freeBytes: number | null;
  warnings: string[];
}

export interface UsbExportResult {
  plan: UsbExportPlan;
  copied: number;
  skipped: number;
  analysisCopied: number;
  pdbPath: string;
  backupDir: string | null;
  totalTracksOnStick: number;
  totalPlaylistsOnStick: number;
}

interface ManifestTrack extends PdbTrackIn {
  sourceId: string;
}

interface Manifest {
  version: 1;
  writtenBy: string;
  writtenAt: string;
  pdbSha256: string;
  tracks: ManifestTrack[];
  playlists: PdbPlaylistIn[];
}

// ------------------------------------------------------------------ paths

/** Makes a name safe for FAT32/exFAT (what most sticks use). */
export function safeSegment(s: string, max = 80): string {
  // eslint-disable-next-line no-control-regex
  let out = s.replace(/[\x00-\x1f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (out.length > max) out = out.slice(0, max).trim();
  out = out.replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(out)) out = `_${out}`;
  return out || 'Unknown';
}

/** Where a track's audio goes on the stick, Rekordbox style: /Contents/Artist/Album/file. */
export function deviceAudioPath(t: Pick<Track, 'artist' | 'album' | 'path' | 'title' | 'fileType'>): string {
  const local = toLocalPath(t.path);
  const base = local.split(/[\\/]/).pop() || `${t.title}.${t.fileType || 'mp3'}`;
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot).replace(/[^.\w]/g, '') : '';
  return `/Contents/${safeSegment(t.artist || 'UnknownArtist')}/${safeSegment(t.album || 'UnknownAlbum')}/${safeSegment(stem, 100)}${ext}`;
}

/** Analysis folder for a track on the stick, derived from its audio path. */
export function deviceAnlzPath(audioPath: string): string {
  const h = createHash('md5').update(audioPath).digest('hex').toUpperCase();
  return `/PIONEER/USBANLZ/P${h.slice(0, 3)}/${h.slice(3, 11)}/ANLZ0000.DAT`;
}

function onDrive(root: string, devicePath: string): string {
  return join(root, ...devicePath.split('/').filter(Boolean));
}

/**
 * Points the PPTH (file path) tag of an ANLZ file at `audioPath`. Players use
 * it to check the analysis belongs to the file. Returns the input unchanged if
 * it isn't an ANLZ file or has no path tag.
 */
export function rewriteAnlzPath(buf: Buffer, audioPath: string): Buffer {
  if (buf.length < 28 || buf.toString('latin1', 0, 4) !== 'PMAI') return buf;
  const lenHeader = buf.readUInt32BE(4);
  let at = lenHeader;
  while (at + 12 <= buf.length) {
    const tag = buf.toString('latin1', at, at + 4);
    const tagHeader = buf.readUInt32BE(at + 4);
    const tagLen = buf.readUInt32BE(at + 8);
    if (tagLen < 12 || at + tagLen > buf.length) return buf;
    if (tag === 'PPTH') {
      const utf16be = Buffer.from(audioPath + '\u0000', 'utf16le').swap16();
      const head = Buffer.from(buf.subarray(at, at + tagHeader));
      head.writeUInt32BE(tagHeader + utf16be.length, 8);
      head.writeUInt32BE(utf16be.length, 12);
      const out = Buffer.concat([buf.subarray(0, at), head, utf16be, buf.subarray(at + tagLen)]);
      out.writeUInt32BE(out.length, 8);
      return out;
    }
    at += tagLen;
  }
  return buf;
}

// ------------------------------------------------------------------ stick state

function sha256(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex');
}

async function readManifest(root: string): Promise<{ manifest: Manifest | null; foreign: boolean }> {
  const pdb = join(root, 'PIONEER', 'rekordbox', 'export.pdb');
  if (!existsSync(pdb)) return { manifest: null, foreign: false };
  try {
    const m = JSON.parse(await fsp.readFile(join(root, 'PIONEER', 'rekordbox', USB_MANIFEST), 'utf8')) as Manifest;
    if (m.version === 1 && m.pdbSha256 === sha256(await fsp.readFile(pdb))) return { manifest: m, foreign: false };
  } catch {
    /* no or unreadable manifest */
  }
  return { manifest: null, foreign: true };
}

async function freeSpace(root: string): Promise<number | null> {
  try {
    const s = await fsp.statfs(root);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

function inside(child: string, parent: string): boolean {
  const c = resolve(child);
  const p = resolve(parent);
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

// ------------------------------------------------------------------ track details

interface Extra {
  sampleRate: number;
  sampleDepth: number;
  trackNumber: number;
  fileSize: number;
}

function extras(lib: RekordboxLibrary, ids: string[]): Map<string, Extra> {
  const out = new Map<string, Extra>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    try {
      const { rows } = lib.query(`SELECT ID, SampleRate, BitDepth, TrackNo, FileSize FROM djmdContent WHERE ID IN (${chunk.map(() => '?').join(',')})`, chunk, { maxRows: 1000 });
      for (const [id, rate, depth, no, size] of rows) {
        out.set(String(id), { sampleRate: Number(rate) || 0, sampleDepth: Number(depth) || 0, trackNumber: Number(no) || 0, fileSize: Number(size) || 0 });
      }
    } catch {
      /* older schema: fall back to defaults */
    }
  }
  return out;
}

const COLOR_IDS: Record<string, number> = { pink: 1, red: 2, orange: 3, yellow: 4, green: 5, aqua: 6, blue: 7, purple: 8 };

function toPdbTrack(t: Track, id: number, devicePath: string, anlzPath: string, x: Extra | undefined, size: number): PdbTrackIn {
  return {
    id,
    title: t.title,
    artist: t.artist,
    album: t.album,
    genre: t.genre,
    label: t.label,
    remixer: t.remixer,
    key: t.key || t.camelot || '',
    bpm: t.bpm,
    durationSec: t.durationSec,
    rating: t.rating,
    colorId: COLOR_IDS[(t.color ?? '').toLowerCase()] ?? 0,
    bitrate: t.bitrate,
    sampleRate: x?.sampleRate || 44100,
    sampleDepth: x?.sampleDepth || 16,
    fileSize: size || x?.fileSize || 0,
    playCount: t.playCount,
    year: t.year,
    trackNumber: x?.trackNumber ?? 0,
    comment: t.comment,
    dateAdded: t.dateAdded?.slice(0, 10) ?? null,
    path: devicePath,
    anlzPath,
    analyzeDate: anlzPath ? new Date().toISOString().slice(0, 10) : null,
    fileType: t.fileType || devicePath.split('.').pop() || '',
  };
}

// ------------------------------------------------------------------ plan

export async function planUsbExport(lib: RekordboxLibrary, opts: UsbExportOptions): Promise<UsbExportPlan> {
  const root = resolve(opts.root);
  const warnings: string[] = [];
  const base: UsbExportPlan = { root, mode: 'blocked', tracks: [], playlists: [], keptPlaylists: [], bytesToCopy: 0, freeBytes: null, warnings };
  if (!existsSync(root)) return { ...base, blocked: `"${opts.root}" doesn't exist. Plug in the stick and give its drive (for example /Volumes/MYUSB or E:\\).` };
  if (inside(root, lib.dataDir) || inside(lib.dataDir, root)) return { ...base, blocked: 'That folder holds (or is inside) your Rekordbox library. Pick the USB stick or SD card instead.' };
  if (!opts.playlists.length || opts.playlists.every((p) => !p.trackIds.length)) return { ...base, blocked: 'Nothing to export: the set or playlist has no tracks.' };

  const { manifest, foreign } = await readManifest(root);
  let mode: UsbExportPlan['mode'] = manifest ? 'update' : foreign ? 'replace' : 'new';
  if (foreign && !opts.replace) {
    return {
      ...base,
      blocked:
        'This stick already has a library that Rekordbox wrote. Writing here would replace it, so nothing was changed. ' +
        'Use an empty stick, export from Rekordbox instead, or ask again with replace=true (the old library files are backed up on the stick first; the music files stay).',
    };
  }

  const existing = new Map((manifest?.tracks ?? []).map((t) => [t.path.toLowerCase(), t]));
  const seen = new Set<string>();
  const tracks: UsbPlanTrack[] = [];
  for (const p of opts.playlists) {
    for (const id of p.trackIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const t = lib.track(id);
      if (!t) continue;
      const devicePath = deviceAudioPath(t);
      const label = { id, artist: t.artist, title: t.title, devicePath, analysed: !!lib.analysisFiles(id).dat };
      if (t.source === 'streaming' || !t.path) {
        tracks.push({ ...label, status: 'streaming', bytes: 0 });
        continue;
      }
      const local = toLocalPath(t.path);
      const st = await fsp.stat(local).catch(() => null);
      if (!st?.isFile()) {
        tracks.push({ ...label, status: 'missing-file', bytes: 0 });
        continue;
      }
      const dest = await fsp.stat(onDrive(root, devicePath)).catch(() => null);
      const onStick = !!dest && dest.size === st.size;
      tracks.push({ ...label, status: onStick ? 'on-stick' : 'copy', bytes: st.size });
      if (onStick && !existing.has(devicePath.toLowerCase()) && mode === 'new') warnings.push(`${t.artist} – ${t.title} is already on the stick at ${devicePath}; it will be reused.`);
    }
  }

  const exportable = tracks.filter((t) => t.status === 'copy' || t.status === 'on-stick');
  const streaming = tracks.filter((t) => t.status === 'streaming').length;
  const missing = tracks.filter((t) => t.status === 'missing-file').length;
  if (streaming) warnings.push(`${streaming} streaming track${streaming > 1 ? 's' : ''} can't go on a stick (CDJs play streaming tracks over the network only). They are left out.`);
  if (missing) warnings.push(`${missing} track${missing > 1 ? "s'" : "'s"} audio file can't be found on this computer. Left out.`);
  const unanalysed = exportable.filter((t) => !t.analysed).length;
  if (unanalysed) warnings.push(`${unanalysed} track${unanalysed > 1 ? 's have' : ' has'} no analysis, so CDJs will show no waveform, beat grid or cues for ${unanalysed > 1 ? 'them' : 'it'}. Analyse in Rekordbox first for the best result.`);

  const folderId = opts.folder ? (manifest?.playlists.find((p) => p.folder && p.parentId === 0 && p.name === opts.folder)?.id ?? null) : 0;
  const playlists = opts.playlists.map((p) => {
    const ids = new Set(exportable.map((t) => t.id));
    const count = p.trackIds.filter((id) => ids.has(id)).length;
    const replaces = folderId !== null && !!manifest?.playlists.some((x) => !x.folder && x.parentId === folderId && x.name === p.name);
    return { name: p.name, tracks: count, replaces };
  });
  const replaced = new Set(playlists.filter((p) => p.replaces).map((p) => p.name));
  const keptPlaylists = (manifest?.playlists ?? []).filter((p) => !p.folder && !(p.parentId === folderId && replaced.has(p.name))).map((p) => p.name);

  const bytesToCopy = exportable.filter((t) => t.status === 'copy').reduce((a, t) => a + t.bytes, 0);
  const freeBytes = await freeSpace(root);
  if (!exportable.length) return { ...base, mode: 'blocked', tracks, playlists, keptPlaylists, blocked: 'None of these tracks can go on a stick (streaming-only or missing files).' };
  if (freeBytes !== null && bytesToCopy + 2_000_000 > freeBytes) {
    return { ...base, mode: 'blocked', tracks, playlists, keptPlaylists, bytesToCopy, freeBytes, blocked: `Not enough space: needs ${gb(bytesToCopy)}, the stick has ${gb(freeBytes)} free.` };
  }
  if (mode === 'replace') warnings.push('The library Rekordbox wrote on this stick will be replaced. Its database files are moved to PIONEER/rekordbox/backup first, and music files stay where they are.');
  return { root, mode, tracks, playlists, keptPlaylists, bytesToCopy, freeBytes, warnings };
}

export function gb(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`;
}

// ------------------------------------------------------------------ write

async function copyIfNeeded(from: string, to: string, size: number): Promise<boolean> {
  const st = await fsp.stat(to).catch(() => null);
  if (st && st.size === size) return false;
  await fsp.mkdir(dirname(to), { recursive: true });
  const part = `${to}.part`;
  await fsp.copyFile(from, part);
  await fsp.rename(part, to);
  return true;
}

async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  await fsp.mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, path);
}

/** Runs an export. Re-plans first and throws if the plan is blocked. */
export async function runUsbExport(lib: RekordboxLibrary, opts: UsbExportOptions & { writtenBy?: string; readOnly?: boolean; onProgress?: (done: number, total: number) => void }): Promise<UsbExportResult> {
  if (opts.readOnly ?? readOnlyFromEnv()) throw new ReadOnlyError();
  const plan = await planUsbExport(lib, opts);
  if (plan.mode === 'blocked') throw new Error(plan.blocked ?? 'Export blocked');
  const root = plan.root;
  const rbDir = join(root, 'PIONEER', 'rekordbox');
  const pdbPath = join(rbDir, 'export.pdb');
  const { manifest } = plan.mode === 'update' ? await readManifest(root) : { manifest: null };

  // Back up what's there before changing anything.
  let backupDir: string | null = null;
  if (existsSync(pdbPath)) {
    backupDir = join(rbDir, 'backup', new Date().toISOString().replace(/[:.]/g, '-'));
    await fsp.mkdir(backupDir, { recursive: true });
    for (const f of ['export.pdb', 'exportExt.pdb', USB_MANIFEST]) {
      const p = join(rbDir, f);
      if (!existsSync(p)) continue;
      if (f === 'exportExt.pdb') await fsp.rename(p, join(backupDir, f)); // stale once export.pdb changes
      else await fsp.copyFile(p, join(backupDir, f));
    }
  }

  // Track table: keep what our earlier exports put there, add the new ones.
  const byPath = new Map<string, ManifestTrack>();
  for (const t of manifest?.tracks ?? []) byPath.set(t.path.toLowerCase(), t);
  let nextId = Math.max(0, ...[...byPath.values()].map((t) => t.id)) + 1;
  const idFor = new Map<string, number>();
  const todo = plan.tracks.filter((t) => t.status === 'copy' || t.status === 'on-stick');
  // Sample rate, bit depth and track number come from the raw database.
  await (lib as { ready?: () => Promise<void> }).ready?.().catch(() => {});
  const x = extras(lib, todo.map((t) => t.id));
  let copied = 0;
  let skipped = 0;
  let analysisCopied = 0;
  let done = 0;
  for (const p of todo) {
    const t = lib.track(p.id)!;
    const local = toLocalPath(t.path);
    if (await copyIfNeeded(local, onDrive(root, p.devicePath), p.bytes)) copied++;
    else skipped++;
    const files = lib.analysisFiles(t.id);
    let anlzPath = '';
    if (files.dat) {
      anlzPath = deviceAnlzPath(p.devicePath);
      const pairs: Array<[string | null, string]> = [[files.dat, anlzPath], [files.ext, anlzPath.replace(/\.DAT$/, '.EXT')], [files.ex2, anlzPath.replace(/\.DAT$/, '.2EX')]];
      for (const [from, to] of pairs) {
        if (!from) continue;
        await writeAtomic(onDrive(root, to), rewriteAnlzPath(await fsp.readFile(from), p.devicePath));
      }
      analysisCopied++;
    }
    const prev = byPath.get(p.devicePath.toLowerCase());
    const id = prev?.id ?? nextId++;
    idFor.set(t.id, id);
    byPath.set(p.devicePath.toLowerCase(), { ...toPdbTrack(t, id, p.devicePath, anlzPath, x.get(t.id), p.bytes), sourceId: t.id });
    opts.onProgress?.(++done, todo.length);
  }

  // Playlists: keep earlier ones, replace same-named ones in the same folder.
  const playlists: PdbPlaylistIn[] = (manifest?.playlists ?? []).map((p) => ({ ...p, trackIds: [...p.trackIds] }));
  let nextPl = Math.max(0, ...playlists.map((p) => p.id)) + 1;
  let parentId = 0;
  if (opts.folder) {
    const f = playlists.find((p) => p.folder && p.parentId === 0 && p.name === opts.folder);
    parentId = f?.id ?? nextPl++;
    if (!f) playlists.push({ id: parentId, parentId: 0, name: opts.folder, folder: true, trackIds: [] });
  }
  for (const req of opts.playlists) {
    const trackIds = req.trackIds.map((id) => idFor.get(id)).filter((n): n is number => n !== undefined);
    const same = playlists.find((p) => !p.folder && p.parentId === parentId && p.name === req.name);
    if (same) same.trackIds = trackIds;
    else playlists.push({ id: nextPl++, parentId, name: req.name, folder: false, trackIds });
  }

  const tracks = [...byPath.values()].sort((a, b) => a.id - b.id);
  const pdb = writeExportPdb({ tracks, playlists });
  await writeAtomic(pdbPath, pdb);
  const m: Manifest = { version: 1, writtenBy: opts.writtenBy ?? 'Rekordbox Companion', writtenAt: new Date().toISOString(), pdbSha256: sha256(pdb), tracks, playlists };
  await writeAtomic(join(rbDir, USB_MANIFEST), JSON.stringify(m, null, 1));
  return { plan, copied, skipped, analysisCopied, pdbPath, backupDir, totalTracksOnStick: tracks.length, totalPlaylistsOnStick: playlists.filter((p) => !p.folder).length };
}

/**
 * Drives that look like USB sticks or SD cards (with or without a Rekordbox
 * export): macOS /Volumes (not the system disk), Windows drive letters D–Z,
 * Linux /media and /run/media.
 */
export async function listRemovableDrives(): Promise<Array<{ root: string; name: string; hasExport: boolean }>> {
  const roots: string[] = [];
  if (process.platform === 'win32') {
    for (const c of 'DEFGHIJKLMNOPQRSTUVWXYZ') if (existsSync(`${c}:\\`)) roots.push(`${c}:\\`);
  } else {
    const user = process.env.USER ?? '';
    for (const base of ['/Volumes', `/media/${user}`, `/run/media/${user}`]) {
      const list = await fsp.readdir(base, { withFileTypes: true }).catch(() => []);
      for (const d of list) {
        const p = join(base, d.name);
        // Skip the macOS system volume (a symlink to /) and hidden volumes.
        if (d.name.startsWith('.') || d.isSymbolicLink()) continue;
        if (base === '/Volumes' && /^(Macintosh HD|Recovery|Preboot|VM|Data|Update)$/i.test(d.name)) continue;
        roots.push(p);
      }
    }
  }
  return roots.map((root) => ({ root, name: root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || root, hasExport: existsSync(join(root, 'PIONEER', 'rekordbox', 'export.pdb')) }));
}

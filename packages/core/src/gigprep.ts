/**
 * Gig prep: a per-track readiness check for a set (files, analysis, cues,
 * formats), a USB export check against the device library on a stick, a
 * comparison between the laptop library and a USB library, and a printable
 * set sheet.
 */
import type { AnlzData } from './anlz.js';
import type { Cue, Track } from './library.js';
import type { DeviceLibrary, DeviceTrack } from './pdb.js';

export type CheckLevel = 'ok' | 'warn' | 'fail';

export interface PrepIssue {
  level: Exclude<CheckLevel, 'ok'>;
  text: string;
}

export interface PrepTrackInfo {
  /** null when not checked */
  fileExists: boolean | null;
  cues: Cue[];
  analysis: Pick<AnlzData, 'beats' | 'phrases'> | null;
}

export interface PrepTrack {
  track: Track;
  hotCues: number;
  memoryCues: number;
  hasPhrases: boolean;
  level: CheckLevel;
  issues: PrepIssue[];
}

const CDJ_FORMATS = /\.(mp3|m4a|aac|mp4|wav|aif|aiff)$/i;
const NEWER_CDJ_FORMATS = /\.(flac|alac)$/i;

function ext(path: string): string {
  return /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';
}

/** Checks one track for anything that could go wrong at the gig. */
export function prepTrack(t: Track, info: PrepTrackInfo): PrepTrack {
  const issues: PrepIssue[] = [];
  const hot = info.cues.filter((c) => c.kind === 'hot').length;
  const mem = info.cues.filter((c) => c.kind === 'memory').length;
  const hasPhrases = !!info.analysis?.phrases?.length;

  if (t.source === 'streaming') issues.push({ level: 'warn', text: 'Streaming track: needs internet at the venue and cannot go on a USB stick. Buy or download it before the gig.' });
  else if (info.fileExists === false) issues.push({ level: 'fail', text: 'Audio file is missing. Relocate it in Rekordbox (right-click → Relocate) before exporting.' });
  if (!t.analysed || (info.analysis && !info.analysis.beats?.length)) issues.push({ level: 'fail', text: 'Not analysed: no beat grid, so sync and phrase cues will not work. Analyse it in Rekordbox.' });
  if (!t.camelot) issues.push({ level: 'warn', text: 'No key detected.' });
  if (!hot && !mem) issues.push({ level: 'warn', text: 'No cues set: add at least a memory cue at the first beat so you can load and go.' });
  if (t.path && t.source !== 'streaming') {
    const e = ext(t.path);
    if (NEWER_CDJ_FORMATS.test(t.path)) issues.push({ level: 'warn', text: `${e.toUpperCase()} only plays on CDJ-2000NXS2, CDJ-3000, XDJ-1000MK2 and newer. Have an MP3/AIFF copy if the booth has older players.` });
    else if (e && !CDJ_FORMATS.test(t.path)) issues.push({ level: 'fail', text: `.${e} files don't play on CDJs. Convert to AIFF, WAV or 320 kbps MP3.` });
  }
  if (t.bitrate > 0 && t.bitrate < 256 && !/wav|aif|flac|alac/i.test(t.path)) issues.push({ level: 'warn', text: `Low bitrate (${t.bitrate} kbps): can sound thin on a club system.` });
  if (t.durationSec > 0 && t.durationSec < 90) issues.push({ level: 'warn', text: 'Very short track (under 1:30): have the next one ready early.' });
  const level: CheckLevel = issues.some((i) => i.level === 'fail') ? 'fail' : issues.length ? 'warn' : 'ok';
  return { track: t, hotCues: hot, memoryCues: mem, hasPhrases, level, issues };
}

// ------------------------------------------------------------------ USB matching

function norm(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function base(path: string): string {
  return (path.split(/[\\/]/).pop() ?? '').toLowerCase();
}

/** Looks up laptop tracks on a device library by file name and length, then by artist + title. */
export class DeviceIndex {
  private byFile = new Map<string, DeviceTrack[]>();
  private byName = new Map<string, DeviceTrack[]>();

  constructor(readonly device: DeviceLibrary) {
    for (const t of device.tracks) {
      const f = base(t.filename || t.path);
      if (f) (this.byFile.get(f) ?? this.byFile.set(f, []).get(f)!).push(t);
      const k = `${norm(t.artist)}|${norm(t.title)}`;
      (this.byName.get(k) ?? this.byName.set(k, []).get(k)!).push(t);
    }
  }

  find(t: Pick<Track, 'path' | 'artist' | 'title' | 'durationSec'>): DeviceTrack | null {
    const close = (d: DeviceTrack): boolean => !t.durationSec || !d.durationSec || Math.abs(d.durationSec - t.durationSec) <= 2;
    const f = this.byFile.get(base(t.path))?.find(close);
    if (f) return f;
    return this.byName.get(`${norm(t.artist)}|${norm(t.title)}`)?.find(close) ?? null;
  }
}

export interface UsbTrackCheck {
  trackId: string;
  level: CheckLevel;
  text: string;
  deviceTrackId: string | null;
}

export interface UsbCheck {
  drive: string;
  exportedAt: string | null;
  onUsb: number;
  missing: number;
  outdated: number;
  checks: UsbTrackCheck[];
  /** Playlists on the stick that contain the whole set, if any */
  playlistsWithSet: string[];
}

/** Checks that every track of a set is on the USB export, analysed, and exported with the current grid. */
export function checkUsb(tracks: Track[], device: DeviceLibrary): UsbCheck {
  const idx = new DeviceIndex(device);
  const checks: UsbTrackCheck[] = tracks.map((t) => {
    const d = idx.find(t);
    if (!d) return { trackId: t.id, level: 'fail', deviceTrackId: null, text: 'Not on the USB. Export it from Rekordbox (drag it onto the device, or sync the playlist).' };
    if (!d.anlzPath) return { trackId: t.id, level: 'warn', deviceTrackId: d.id, text: 'On the USB but without analysis: CDJs will show no waveform or beat grid. Re-export it.' };
    if (t.bpm && d.bpm && Math.abs(t.bpm - d.bpm) > 0.05) return { trackId: t.id, level: 'warn', deviceTrackId: d.id, text: `On the USB with an old beat grid (${d.bpm} BPM there, ${t.bpm} BPM on the laptop). Re-export it so the grid and cues match.` };
    return { trackId: t.id, level: 'ok', deviceTrackId: d.id, text: 'On the USB.' };
  });
  const ids = new Set(checks.map((c) => c.deviceTrackId).filter(Boolean) as string[]);
  const playlistsWithSet = device.playlists.filter((p) => !p.folder && ids.size > 0 && [...ids].every((id) => p.trackIds.includes(id))).map((p) => p.name);
  return {
    drive: device.name,
    exportedAt: device.exportedAt,
    onUsb: checks.filter((c) => c.level !== 'fail').length,
    missing: checks.filter((c) => c.level === 'fail').length,
    outdated: checks.filter((c) => c.level === 'warn').length,
    checks,
    playlistsWithSet,
  };
}

export interface LibraryComparison {
  device: string;
  deviceTracks: number;
  devicePlaylists: number;
  /** Laptop tracks (from the compared scope) that are not on the device */
  missingOnDevice: Track[];
  /** Device tracks that no longer exist in the laptop library */
  onlyOnDevice: DeviceTrack[];
  /** Same track on both, but the beat grid/BPM changed since the export */
  changed: Array<{ track: Track; device: DeviceTrack }>;
}

/** Compares the laptop library (or a playlist from it) with a USB/SD device library. */
export function compareLibraries(laptop: readonly Track[], device: DeviceLibrary, scope?: readonly Track[]): LibraryComparison {
  const idx = new DeviceIndex(device);
  const list = (scope ?? laptop).filter((t) => !t.isSample && t.source !== 'streaming');
  const missingOnDevice: Track[] = [];
  const changed: Array<{ track: Track; device: DeviceTrack }> = [];
  for (const t of list) {
    const d = idx.find(t);
    if (!d) missingOnDevice.push(t);
    else if (t.bpm && d.bpm && Math.abs(t.bpm - d.bpm) > 0.05) changed.push({ track: t, device: d });
  }
  const laptopFiles = new Set(laptop.map((t) => base(t.path)));
  const laptopNames = new Set(laptop.map((t) => `${norm(t.artist)}|${norm(t.title)}`));
  const onlyOnDevice = device.tracks.filter((d) => !laptopFiles.has(base(d.filename || d.path)) && !laptopNames.has(`${norm(d.artist)}|${norm(d.title)}`));
  return { device: device.name, deviceTracks: device.tracks.length, devicePlaylists: device.playlists.filter((p) => !p.folder).length, missingOnDevice, onlyOnDevice, changed };
}

// ------------------------------------------------------------------ printable sheet

export interface SheetRow {
  track: Track;
  energy: number;
  startsAt: string;
  hotCues: number;
  memoryCues: number;
  level: CheckLevel;
  /** How to mix into the next track (from plan_transitions) */
  mixNote?: string;
}

export interface SheetData {
  name: string;
  date?: string;
  venue?: string;
  playTime: string;
  rows: SheetRow[];
  usb?: UsbCheck | null;
  tips?: string[];
}

function h(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export const PACKING_LIST = [
  'Two USB sticks with the same export (one is a backup)',
  'Headphones, plus a 3.5 mm to 6.3 mm adapter',
  'Laptop charger and the audio interface or controller cable',
  'Earplugs',
  'Ask the venue: player models (CDJ-3000? NXS2?), mixer, and when you can soundcheck',
];

/** A clean, printable one-page set sheet with a check box per track. */
export function renderGigSheet(d: SheetData): string {
  const mark: Record<CheckLevel, string> = { ok: '', warn: '!', fail: '✕' };
  const rows = d.rows
    .map(
      (r, i) => `<tr class="${r.level}">
  <td class="box">☐</td><td class="n">${i + 1}</td><td class="t">${h(r.startsAt)}</td>
  <td><b>${h(r.track.title)}</b><br><span>${h(r.track.artist)}</span>${r.mixNote ? `<div class="mix">↓ ${h(r.mixNote)}</div>` : ''}</td>
  <td class="n">${r.track.bpm || '–'}</td><td class="n">${h(r.track.camelot ?? '–')}</td><td class="n">${r.energy}</td>
  <td class="n">${r.hotCues}H ${r.memoryCues}M</td><td class="n flag">${mark[r.level]}</td></tr>`,
    )
    .join('\n');
  const usb = d.usb
    ? `<p class="usb">USB “${h(d.usb.drive)}”: ${d.usb.onUsb}/${d.rows.length} tracks on it${d.usb.missing ? `, <b>${d.usb.missing} missing</b>` : ''}${d.usb.outdated ? `, ${d.usb.outdated} need re-exporting` : ''}.</p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${h(d.name)} · set sheet</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font: 11px/1.35 -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; margin: 0; }
  h1 { font-size: 18px; margin: 0 0 2px; } .sub { color: #555; margin: 0 0 8px; }
  table { width: 100%; border-collapse: collapse; } th, td { padding: 4px 5px; border-bottom: 1px solid #ddd; vertical-align: top; text-align: left; }
  th { font-size: 9px; text-transform: uppercase; letter-spacing: .04em; color: #666; }
  td.n, th.n { text-align: right; white-space: nowrap; } td.t { white-space: nowrap; color: #555; } td.box { font-size: 14px; width: 14px; }
  td span { color: #555; } .mix { color: #444; font-size: 10px; margin-top: 2px; }
  tr.fail td { background: #fdecec; } tr.warn .flag { color: #b26b00; } tr.fail .flag { color: #c00; font-weight: 700; }
  .cols { display: flex; gap: 24px; margin-top: 12px; } .cols div { flex: 1; } h2 { font-size: 12px; margin: 10px 0 4px; } ul { margin: 0; padding-left: 16px; }
  .usb { margin: 6px 0; } footer { margin-top: 12px; color: #888; font-size: 9px; }
</style></head><body>
<h1>${h(d.name)}</h1>
<p class="sub">${[d.venue, d.date, `${d.rows.length} tracks`, d.playTime].filter(Boolean).map(h).join(' · ')}</p>
${usb}
<table><thead><tr><th></th><th class="n">#</th><th>Start</th><th>Track</th><th class="n">BPM</th><th class="n">Key</th><th class="n">Energy</th><th class="n">Cues</th><th class="n"></th></tr></thead>
<tbody>
${rows}
</tbody></table>
<div class="cols">
  <div><h2>Before you leave</h2><ul>${PACKING_LIST.map((x) => `<li>☐ ${h(x)}</li>`).join('')}</ul></div>
  ${d.tips?.length ? `<div><h2>For this gig</h2><ul>${d.tips.map((x) => `<li>${h(x)}</li>`).join('')}</ul></div>` : ''}
</div>
<footer>! needs attention · ✕ fix before the gig · H hot cues · M memory cues · Made with Rekordbox Companion</footer>
</body></html>
`;
}

/**
 * Gig-day tools: gig_prep (readiness check, USB check and a printable set
 * sheet) and usb_library (read the library on a USB stick or SD card and
 * compare it with the laptop).
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import {
  checkUsb,
  compareLibraries,
  DjBrain,
  findVenue,
  listDeviceExports,
  openDeviceLibrary,
  planTransition,
  PLAYED_FRACTION,
  prepTrack,
  renderGigSheet,
  toLocalPath,
  toPublic,
  type DeviceLibrary,
  type RekordboxLibrary,
  type Track,
} from '@rekordbox-companion/core';
import type { DjToolContext } from './dj-tools.js';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function label(t: { artist: string; title: string }): string {
  return t.artist ? `${t.artist} – ${t.title}` : t.title;
}

function clock(sec: number): string {
  const s = Math.round(sec);
  const hh = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
}

function slug(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'set';
}

async function openDrive(drive: string | undefined): Promise<{ device: DeviceLibrary | null; drives: Array<{ root: string; name: string }>; error?: string }> {
  const drives = await listDeviceExports();
  if (drive && drive !== 'auto') {
    const device = await openDeviceLibrary(drive);
    return device ? { device, drives } : { device: null, drives, error: `No Rekordbox export found at "${drive}". Pick the drive itself (the one with a PIONEER folder).` };
  }
  if (!drives.length) return { device: null, drives, error: 'No USB stick or SD card with a Rekordbox export is plugged in. Export to one from Rekordbox, or give the drive path.' };
  if (drives.length > 1 && !drive) return { device: null, drives, error: `Several drives have Rekordbox exports: ${drives.map((d) => d.name).join(', ')}. Say which one.` };
  return { device: await openDeviceLibrary(drives[0]!.root), drives };
}

export async function setTracks(ctx: DjToolContext, lib: RekordboxLibrary, a: { setId?: string; trackIds?: string[]; playlist?: string }): Promise<{ name: string; tracks: Track[] } | string> {
  if (a.setId) {
    const set = await ctx.store.getSet(a.setId);
    if (!set) return `No saved set with id "${a.setId}".`;
    return { name: set.name, tracks: set.tracks.map((t) => lib.track(t.id)).filter((t): t is Track => !!t) };
  }
  if (a.trackIds?.length) return { name: 'Set', tracks: a.trackIds.map((id) => lib.track(id)).filter((t): t is Track => !!t) };
  if (a.playlist) {
    const p = lib.findPlaylist(a.playlist);
    if (!p) return `No playlist matches "${a.playlist}".`;
    return { name: p.name, tracks: lib.playlistTracks(p.id) };
  }
  const active = await ctx.store.getActive();
  if (active) return { name: active.set.name, tracks: active.set.tracks.map((t) => lib.track(t.id)).filter((t): t is Track => !!t) };
  return 'Give a setId, trackIds or a playlist (or save a set with build_set first).';
}

export function registerGigTools(server: McpServer, ctx: DjToolContext): void {
  const { withLibrary, ok, fail, brief, uiMeta } = ctx;

  // ------------------------------------------------------------------ gig_prep
  registerAppTool(
    server,
    'gig_prep',
    {
      title: 'Gig prep',
      description:
        'Gets a set ready for the gig: checks every track (file present, analysed, key, cues set, CDJ-compatible format, bitrate, streaming-only), ' +
        'optionally checks the USB stick (every track exported, analysed, with the current beat grid), and writes a printable set sheet with start times, cues, mix notes and a packing list. ' +
        'Give a saved set id, trackIds or a playlist; defaults to the active set.',
      inputSchema: z.object({
        setId: z.string().optional(),
        trackIds: z.array(z.string()).optional(),
        playlist: z.string().optional(),
        usb: z.string().optional().describe('"auto" to find a plugged-in Rekordbox USB/SD export, or the drive path'),
        venue: z.string().optional().describe('Venue type for tips on the sheet (club, wedding, bar…)'),
        date: z.string().optional().describe('Gig date for the sheet'),
        sheet: z.boolean().optional().describe('Write the printable set sheet (default true)'),
        mixNotes: z.boolean().optional().describe('Add a mix note per transition to the sheet (default true)'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: uiMeta,
    },
    async (args) =>
      withLibrary(async (lib) => {
        const got = await setTracks(ctx, lib, args);
        if (typeof got === 'string') return fail(got);
        const { name, tracks } = got;
        if (!tracks.length) return fail('That set has no tracks in this library.');
        const brain = DjBrain.for(lib);
        const infos = await Promise.all(
          tracks.map(async (t) => {
            const a = await lib.analysis(t.id).catch(() => null);
            const local = t.source === 'streaming' || !t.path ? null : toLocalPath(t.path);
            return { fileExists: local === null ? null : existsSync(local), cues: lib.cues(t.id), analysis: a };
          }),
        );
        const prepped = tracks.map((t, i) => prepTrack(t, infos[i]!));
        const dupes = new Set(tracks.filter((t, i) => tracks.findIndex((x) => x.id === t.id) !== i).map((t) => t.id));
        for (const p of prepped) if (dupes.has(p.track.id)) p.issues.push({ level: 'warn', text: 'This track is in the set more than once.' });

        let usb = null;
        let usbNote: string | undefined;
        if (args.usb) {
          const { device, error } = await openDrive(args.usb);
          if (device) usb = checkUsb(tracks, device);
          else usbNote = error;
        }

        const venue = args.venue ? findVenue(args.venue) : null;
        let at = 0;
        const rows = prepped.map((p, i) => {
          const startsAt = clock(at);
          at += p.track.durationSec * PLAYED_FRACTION;
          let mixNote: string | undefined;
          if (args.mixNotes !== false && i < tracks.length - 1) {
            const next = tracks[i + 1]!;
            const plan = planTransition(brain, p.track, next, { phrases: infos[i]!.analysis?.phrases ?? null, beats: infos[i]!.analysis?.beats?.slice(0, 4) ?? null, cues: infos[i]!.cues }, { phrases: infos[i + 1]!.analysis?.phrases ?? null, beats: infos[i + 1]!.analysis?.beats?.slice(0, 4) ?? null, cues: infos[i + 1]!.cues });
            mixNote = `mix out at ${clock(plan.mixOutAtMs / 1000)}, ${plan.blendBars} bars${plan.pitchPct ? `, pitch ${plan.pitchPct > 0 ? '+' : ''}${plan.pitchPct}%` : ''}${plan.difficulty === 'hard' ? ' · tricky' : ''}`;
          }
          const usbCheck = usb?.checks[i];
          const level = usbCheck?.level === 'fail' || p.level === 'fail' ? 'fail' : usbCheck?.level === 'warn' || p.level === 'warn' ? 'warn' : 'ok';
          return { track: p.track, energy: brain.energy(p.track).level, startsAt, hotCues: p.hotCues, memoryCues: p.memoryCues, level, mixNote } as const;
        });

        let sheetFile: string | undefined;
        if (args.sheet !== false) {
          const dir = ctx.exportDir ?? join(homedir(), 'Music', 'Rekordbox Companion');
          await mkdir(dir, { recursive: true });
          sheetFile = join(dir, `${slug(name)} - set sheet.html`);
          await writeFile(sheetFile, renderGigSheet({ name, date: args.date, venue: venue?.name, playTime: clock(at), rows: [...rows], usb, tips: venue?.tips }));
        }

        const fails = rows.filter((r) => r.level === 'fail').length;
        const warns = rows.filter((r) => r.level === 'warn').length;
        const verdict = fails ? `${fails} track${fails > 1 ? 's' : ''} must be fixed before the gig.` : warns ? `Ready, with ${warns} thing${warns > 1 ? 's' : ''} worth a look.` : 'Ready to go.';
        const problems = prepped
          .map((p, i) => ({ p, u: usb?.checks[i] }))
          .filter(({ p, u }) => p.issues.length || (u && u.level !== 'ok'))
          .map(({ p, u }) => ({ ...brief(toPublic(p.track)), issues: [...p.issues.map((x) => `${x.level === 'fail' ? 'FIX' : 'check'}: ${x.text}`), ...(u && u.level !== 'ok' ? [`${u.level === 'fail' ? 'FIX' : 'check'}: ${u.text}`] : [])] }));
        return ok(
          {
            set: name,
            verdict,
            tracks: tracks.length,
            playTime: clock(at),
            needsFixing: fails,
            worthALook: warns,
            problems,
            usb: usb ? { drive: usb.drive, onUsb: usb.onUsb, missing: usb.missing, needReExport: usb.outdated, exportedAt: usb.exportedAt, playlistsWithWholeSet: usb.playlistsWithSet } : usbNote,
            sheetFile,
            note: sheetFile ? 'Open the sheet file in a browser and print it (or save as PDF).' : undefined,
          },
          {
            view: 'prep',
            name,
            verdict,
            playTime: clock(at),
            venue: venue ? { name: venue.name, tips: venue.tips } : null,
            rows: rows.map((r, i) => ({ track: toPublic(r.track), energy: r.energy, startsAt: r.startsAt, hotCues: r.hotCues, memoryCues: r.memoryCues, level: r.level, mixNote: r.mixNote, issues: [...prepped[i]!.issues.map((x) => x.text), ...(usb && usb.checks[i]!.level !== 'ok' ? [usb.checks[i]!.text] : [])] })),
            usb: usb ? { drive: usb.drive, onUsb: usb.onUsb, missing: usb.missing, outdated: usb.outdated } : null,
            usbNote: usbNote ?? null,
            sheetFile: sheetFile ?? null,
          },
        );
      }),
  );

  // --------------------------------------------------------------- usb_library
  registerAppTool(
    server,
    'usb_library',
    {
      title: 'USB / SD library',
      description:
        'Reads the Rekordbox library on a USB stick or SD card (the export CDJs play from) and compares it with the laptop library. ' +
        'Without arguments: finds plugged-in drives and summarises the first. compare="all" or a playlist name lists laptop tracks missing from the stick, ' +
        'tracks whose beat grid changed since the export, and tracks only on the stick. query searches the stick. playlist="name" with show=true lists a playlist on the stick.',
      inputSchema: z.object({
        drive: z.string().optional().describe('Drive path; default: the plugged-in drive with a Rekordbox export'),
        compare: z.string().optional().describe('"all" or a laptop playlist to compare with the stick'),
        query: z.string().optional().describe('Search tracks on the stick by artist or title'),
        playlist: z.string().optional().describe('A playlist on the stick to show'),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: readOnly,
      _meta: uiMeta,
    },
    async ({ drive, compare, query, playlist, limit }) => {
      const { device, drives, error } = await openDrive(drive);
      if (!device) return drives.length || drive ? fail(error ?? 'No drive.') : ok({ drives: [], note: error });
      const lim = limit ?? 25;
      const dt = (t: (typeof device.tracks)[number]) => ({ id: t.id, artist: t.artist, title: t.title, bpm: t.bpm, key: t.camelot ?? t.key, length: clock(t.durationSec), path: t.path });
      const summary = {
        drive: device.name,
        path: device.root,
        exportedAt: device.exportedAt,
        tracks: device.tracks.length,
        hours: Math.round(device.tracks.reduce((a, t) => a + t.durationSec, 0) / 360) / 10,
        playlists: device.playlists.filter((p) => !p.folder).map((p) => ({ name: p.name, tracks: p.trackIds.length })),
        unanalysed: device.tracks.filter((t) => !t.anlzPath).length,
        otherDrives: drives.filter((d) => d.root !== device.root).map((d) => d.name),
      };
      if (playlist) {
        const p = device.playlists.find((x) => x.name.toLowerCase() === playlist.toLowerCase() || x.id === playlist);
        if (!p) return fail(`No playlist "${playlist}" on ${device.name}. Playlists: ${summary.playlists.map((x) => x.name).join(', ') || 'none'}.`);
        const byId = new Map(device.tracks.map((t) => [t.id, t]));
        return ok({ drive: device.name, playlist: p.name, tracks: p.trackIds.map((id) => byId.get(id)).filter((t) => !!t).map((t) => dt(t!)) });
      }
      if (query) {
        const q = query.toLowerCase();
        const hits = device.tracks.filter((t) => `${t.artist} ${t.title} ${t.album} ${t.genre}`.toLowerCase().includes(q));
        return ok({ drive: device.name, total: hits.length, tracks: hits.slice(0, lim).map(dt) });
      }
      if (!compare) return ok(summary, { view: 'usb', ...summary });
      return withLibrary((lib) => {
        let scope: readonly Track[] | undefined;
        if (compare !== 'all') {
          const p = lib.findPlaylist(compare);
          if (!p) return fail(`No laptop playlist matches "${compare}".`);
          scope = lib.playlistTracks(p.id);
        }
        const c = compareLibraries(lib.allTracks(), device, scope);
        return ok(
          {
            ...summary,
            compared: compare,
            missingOnStick: c.missingOnDevice.length,
            gridChangedSinceExport: c.changed.length,
            onlyOnStick: c.onlyOnDevice.length,
            missing: c.missingOnDevice.slice(0, lim).map((t) => brief(toPublic(t))),
            changed: c.changed.slice(0, lim).map((x) => ({ ...brief(toPublic(x.track)), bpmOnStick: x.device.bpm })),
            onlyOnStickTracks: c.onlyOnDevice.slice(0, lim).map(dt),
            note: c.missingOnDevice.length || c.changed.length ? 'Fix it in Rekordbox: select the playlist and choose Sync to device (or drag the tracks onto the stick) to export missing and changed tracks.' : 'The stick is in sync.',
          },
          { view: 'usb', ...summary, compared: compare, missing: c.missingOnDevice.slice(0, lim).map(toPublic), changed: c.changed.length, onlyOnStick: c.onlyOnDevice.length },
        );
      });
    },
  );
}

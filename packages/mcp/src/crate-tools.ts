/**
 * Moving music in and out: import_playlist (Spotify, Beatport, SoundCloud or
 * a pasted list, matched to the library), export_to_usb (a CDJ-ready stick)
 * and set_history (how sets changed over the months).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {
  DjBrain,
  externalLabel,
  fetchPlaylist,
  gb,
  ImportError,
  listRemovableDrives,
  matchPlaylist,
  parsePlaylistText,
  periodLabel,
  planUsbExport,
  runUsbExport,
  setTimeline,
  shopLinks,
  toPublic,
  toSetTrack,
  type ExternalPlaylist,
  type Track,
  type UsbExportPlan,
} from '@rekordbox-companion/core';
import type { DjToolContext } from './dj-tools.js';
import { setTracks } from './gig-tools.js';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function label(t: { artist: string; title: string }): string {
  return t.artist ? `${t.artist} – ${t.title}` : t.title;
}

export function registerCrateTools(server: McpServer, ctx: DjToolContext): void {
  const { withLibrary, ok, fail, brief } = ctx;

  // ------------------------------------------------------------ import_playlist
  server.registerTool(
    'import_playlist',
    {
      title: 'Import a streaming playlist',
      description:
        'Imports a playlist from Spotify, Beatport or SoundCloud (a public link) or from pasted text (one "Artist - Title" per line, a tracklist, an M3U, or a CSV such as an Exportify export), ' +
        'matches every track to the Rekordbox library (handling remixes vs originals, extended/radio edits, feat. credits and files tagged "Artist - Title"), and lists what is missing with store search links. ' +
        'Matched tracks are saved as a set (usable by build_set, gig_prep, export_to_usb and the Stream Deck), and the reply includes an edit_library change that creates a Rekordbox playlist from them. ' +
        'Uses only public pages: no account or API key. Spotify shows up to 100 tracks publicly and SoundCloud only the first few in full; the reply says when a list was cut, and pasting the full list fixes it.',
      inputSchema: z.object({
        url: z.string().optional().describe('Public Spotify, Beatport or SoundCloud playlist/chart/album link'),
        text: z.string().optional().describe('Pasted track list or CSV, instead of (or as well as) a link'),
        name: z.string().optional().describe('Name for the saved set and playlist (default: the source playlist name)'),
        save: z.boolean().optional().describe('Save matched tracks as a set (default true)'),
        includeMaybe: z.boolean().optional().describe('Put "maybe" matches in the saved set and playlist too (default false)'),
        limit: z.number().int().min(1).max(500).optional().describe('Max rows per list in the reply (default 100)'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ url, text, name, save, includeMaybe, limit }) =>
      withLibrary(async (lib) => {
        if (!url && !text) return fail('Give a playlist link (Spotify, Beatport or SoundCloud) or paste the track list.');
        let source: ExternalPlaylist;
        try {
          const parts: ExternalPlaylist[] = [];
          if (url) parts.push(await fetchPlaylist(url));
          if (text) parts.push(parsePlaylistText(text, name ?? parts[0]?.name));
          source = parts.length === 1 ? parts[0]! : { ...parts[0]!, tracks: mergeLists(parts[0]!.tracks, parts[1]!.tracks), complete: true, notes: parts[0]!.notes.filter((n) => !/paste/i.test(n)) };
        } catch (e) {
          return fail(e instanceof ImportError ? e.message : `Import failed: ${(e as Error).message}`);
        }
        if (!source.tracks.length) return fail('No tracks found in that playlist.');
        const result = matchPlaylist(lib.allTracks(), source);
        const lim = limit ?? 100;
        const keep = result.matches.filter((m) => m.track && (m.status === 'matched' || (includeMaybe && m.status === 'maybe')));
        const chosen = keep.map((m) => m.track!).filter((t, i, a) => a.findIndex((x) => x.id === t.id) === i);
        const setName = name ?? source.name;
        let saved: { id: string; name: string } | null = null;
        if ((save ?? true) && chosen.length) {
          const s = await ctx.store.saveSet(setName, chosen.map((t) => toSetTrack(toPublic(t))), `Imported from ${source.service}${source.url ? ` ${source.url}` : ''}`);
          saved = { id: s.id, name: s.name };
        }
        const streaming = chosen.filter((t) => t.source === 'streaming').length;
        return ok({
          playlist: source.name,
          service: source.service,
          tracks: source.tracks.length,
          matched: result.matched,
          maybe: result.maybe,
          missing: result.missing,
          complete: source.complete,
          notes: [
            ...source.notes,
            ...(streaming ? [`${streaming} matched track${streaming > 1 ? 's are' : ' is a'} streaming track${streaming > 1 ? 's' : ''} in Rekordbox (not a local file), so ${streaming > 1 ? 'they' : 'it'} can't go on a USB stick.`] : []),
          ],
          matchedTracks: result.matches.filter((m) => m.status === 'matched').slice(0, lim).map((m) => ({ n: m.index + 1, wanted: externalLabel(m.source), have: brief(toPublic(m.track!)) })),
          maybeTracks: result.matches.filter((m) => m.status === 'maybe').slice(0, lim).map((m) => ({
            n: m.index + 1,
            wanted: externalLabel(m.source),
            closest: brief(toPublic(m.track!)),
            score: m.score,
            note: m.note,
            others: m.alternatives.slice(0, 2).map((a) => ({ id: a.track.id, label: label(a.track), score: Math.round(a.score * 100) / 100 })),
          })),
          missingTracks: result.matches.filter((m) => m.status === 'missing').slice(0, lim).map((m) => ({ n: m.index + 1, wanted: externalLabel(m.source), ...shopLinks(m.source) })),
          savedSet: saved,
          changes: chosen.length ? [{ op: 'createPlaylist', name: setName, trackIds: chosen.map((t) => t.id) }] : [],
          next:
            (chosen.length ? `To make this a Rekordbox playlist, show the user the list and pass "changes" to edit_library. ${saved ? `To put it on a USB stick: export_to_usb with setId "${saved.id}". ` : ''}` : '') +
            (result.maybe ? 'Ask the user to confirm the "maybe" matches (often a different remix or edit); pass the confirmed ids along with the changes. ' : '') +
            (result.missing ? 'Missing tracks have store search links (Beatport, Bandcamp, Traxsource); nothing is bought automatically.' : ''),
        });
      }),
  );

  // ------------------------------------------------------------ export_to_usb
  server.registerTool(
    'export_to_usb',
    {
      title: 'Export to USB for CDJs',
      description:
        'Puts a set or playlists on a USB stick or SD card that Pioneer/AlphaTheta CDJs and XDJs can play: copies the audio into Contents/, copies each track\'s analysis (beat grid, waveforms, cues) and writes the PIONEER/rekordbox/export.pdb library. ' +
        'Always run without confirm first: that returns a plan (what gets copied, space needed, tracks that can\'t go: streaming-only or missing files, unanalysed tracks) and writes nothing. Show it to the user, then call again with confirm=true. ' +
        'Sticks this extension wrote get new playlists merged in (same name in the same folder is replaced). A stick whose library Rekordbox wrote is never touched unless replace=true, which backs up its database files on the stick first (music files stay). ' +
        'For sticks that hold your main Rekordbox export, prefer exporting from Rekordbox itself. Give a saved set id, trackIds, a playlist, or several playlists; defaults to the active set.',
      inputSchema: z.object({
        drive: z.string().optional().describe('Drive path (e.g. /Volumes/MYUSB or E:\\). Default: the only USB/SD drive plugged in'),
        setId: z.string().optional(),
        trackIds: z.array(z.string()).optional(),
        playlist: z.string().optional().describe('A Rekordbox playlist to export'),
        playlists: z.array(z.string()).max(50).optional().describe('Several Rekordbox playlists to export'),
        name: z.string().optional().describe('Playlist name on the stick (default: the set or playlist name)'),
        folder: z.string().optional().describe('Folder on the stick to put the playlists in (default "Rekordbox Companion"; "" for the top level)'),
        replace: z.boolean().optional().describe('Allow replacing a library Rekordbox wrote on this stick (backed up first)'),
        confirm: z.boolean().optional().describe('Write to the stick. Without it, only a plan is returned'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      withLibrary(async (lib) => {
        // Which drive?
        let root = args.drive && args.drive !== 'auto' ? args.drive : null;
        if (!root) {
          const drives = await listRemovableDrives();
          if (!drives.length) return fail('No USB stick or SD card found. Plug one in, or give its path as drive.');
          if (drives.length > 1) return fail(`Several drives are plugged in: ${drives.map((d) => `${d.name} (${d.root})`).join(', ')}. Say which one.`);
          root = drives[0]!.root;
        }
        // Which tracks?
        const requests: Array<{ name: string; tracks: Track[] }> = [];
        if (args.playlists?.length) {
          for (const p of args.playlists) {
            const got = await setTracks(ctx, lib, { playlist: p });
            if (typeof got === 'string') return fail(got);
            requests.push(got);
          }
        } else {
          const got = await setTracks(ctx, lib, args);
          if (typeof got === 'string') return fail(got);
          requests.push({ name: args.name ?? got.name, tracks: got.tracks });
        }
        const opts = {
          root,
          playlists: requests.map((r) => ({ name: r.name, trackIds: r.tracks.map((t) => t.id) })),
          folder: args.folder === '' ? null : (args.folder ?? 'Rekordbox Companion'),
          replace: args.replace,
        };
        const plan = await planUsbExport(lib, opts);
        if (plan.mode === 'blocked' || !args.confirm) return ok(describePlan(plan, !args.confirm));
        try {
          const res = await runUsbExport(lib, { ...opts, writtenBy: 'Rekordbox Companion' });
          return ok({
            done: true,
            drive: res.plan.root,
            copied: res.copied,
            alreadyOnStick: res.skipped,
            withAnalysis: res.analysisCopied,
            playlists: res.plan.playlists,
            onStickNow: { tracks: res.totalTracksOnStick, playlists: res.totalPlaylistsOnStick },
            backup: res.backupDir,
            warnings: res.plan.warnings,
            next: 'Eject the stick safely before unplugging it. usb_library can read it back to check.',
          });
        } catch (e) {
          return fail(`The export stopped: ${(e as Error).message}. Nothing on the stick was deleted; run it again to finish.`);
        }
      }),
  );

  // ------------------------------------------------------------ set_history
  server.registerTool(
    'set_history',
    {
      title: 'Set history timeline',
      description:
        'A timeline of how the DJ\'s sets have evolved, from Rekordbox play history: per month (or quarter/year) the number of sessions, tempo, energy, top genres, set length, smoothness of mixing and share of new music, ' +
        'plus the big shifts ("tempo up 4 BPM", "more techno, less house", "playing more new music"), milestones (genre handovers, longest break, busiest period) and the staple tracks that stayed in rotation. ' +
        'Use gig_insights for a single gig and habits; use this for change over time.',
      inputSchema: z.object({
        grain: z.enum(['month', 'quarter', 'year']).optional().describe('Period size (default month)'),
        from: z.string().optional().describe('Start date, YYYY-MM-DD or YYYY-MM'),
        to: z.string().optional().describe('End date, YYYY-MM-DD or YYYY-MM'),
        top: z.number().int().min(1).max(20).optional().describe('Genres and tracks per period (default 5)'),
      }),
      annotations: readOnly,
    },
    async ({ grain, from, to, top }) =>
      withLibrary((lib) => {
        const tl = setTimeline(DjBrain.for(lib), { grain, from, to, top });
        if (!tl.totalSessions) {
          return ok({ sessions: 0, note: tl.undatedSessions ? 'History sessions have no dates, so there is no timeline.' : 'No play history yet. Rekordbox records history when you play in Performance mode or from a USB on CDJs (imported via the USB history).' });
        }
        return ok({
          range: `${tl.from} → ${tl.to}`,
          grain: tl.grain,
          sessions: tl.totalSessions,
          shifts: tl.shifts,
          milestones: tl.milestones,
          staples: tl.staples.map((s) => ({ track: label(s.track), id: s.track.id, periods: s.periods, from: periodLabel(s.first), to: periodLabel(s.last) })),
          periods: tl.periods.map((p) => ({
            period: periodLabel(p.period),
            sessions: p.sessions,
            tracks: p.tracksPlayed,
            hours: Math.round(p.minutes / 6) / 10,
            bpm: p.bpm,
            bpmRange: p.bpmRange,
            energy: p.energy,
            smoothness: p.smoothness,
            newMusicPct: p.debutsPct,
            genres: p.genres.map((g) => `${g.genre} ${g.pct}%`),
            topTracks: p.topTracks.map((t) => `${label(t.track)} ×${t.sessions}`),
            gigs: p.sessionList.map((s) => `${s.date} ${s.name} (${s.tracks} tracks, ${s.bpm} BPM, ${s.arc})`),
          })),
          ...(tl.undatedSessions ? { undatedSessions: tl.undatedSessions } : {}),
        });
      }),
  );
}

/** Adds pasted tracks that the link's page didn't show (by artist + title). */
function mergeLists(a: ExternalPlaylist['tracks'], b: ExternalPlaylist['tracks']): ExternalPlaylist['tracks'] {
  const key = (t: ExternalPlaylist['tracks'][number]) => `${t.artists.join(',').toLowerCase()}|${t.title.toLowerCase()}`;
  const seen = new Set(a.map(key));
  return [...a, ...b.filter((t) => !seen.has(key(t)))];
}

function describePlan(plan: UsbExportPlan, preview: boolean): Record<string, unknown> {
  const count = (s: string) => plan.tracks.filter((t) => t.status === s).length;
  return {
    ...(plan.mode === 'blocked' ? { blocked: plan.blocked } : { preview, mode: plan.mode }),
    drive: plan.root,
    playlists: plan.playlists,
    toCopy: count('copy'),
    alreadyOnStick: count('on-stick'),
    leftOut: plan.tracks.filter((t) => t.status === 'streaming' || t.status === 'missing-file').map((t) => ({ id: t.id, track: label(t), why: t.status === 'streaming' ? 'streaming only' : 'file not found' })),
    unanalysed: plan.tracks.filter((t) => !t.analysed && (t.status === 'copy' || t.status === 'on-stick')).map((t) => label(t)),
    space: { needed: gb(plan.bytesToCopy), free: plan.freeBytes === null ? 'unknown' : gb(plan.freeBytes) },
    keepsOnStick: plan.keptPlaylists,
    warnings: plan.warnings,
    ...(plan.mode !== 'blocked' && preview ? { next: 'Nothing was written. Show this plan to the user; if they agree, call export_to_usb again with the same arguments and confirm=true.' } : {}),
  };
}

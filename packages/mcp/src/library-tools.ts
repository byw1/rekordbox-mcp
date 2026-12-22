/**
 * Repairing, enriching and converting libraries: rescue_missing_files,
 * suggest_cues, look_up_tags, import_dj_library and export_dj_library.
 * Changes to the Rekordbox library go through LibraryEditor like every other
 * edit: a preview here, then apply_library_edit.
 */
import { promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import {
  APP_NAMES,
  checkRelinkTarget,
  cleanUserPath,
  ConvertError,
  findDjLibraries,
  findMovedFiles,
  foreignToXml,
  gb,
  LookupError,
  missingTags,
  onlineLookupBlocked,
  openDjLibrary,
  planConvertExport,
  planConvertImport,
  readPrefs,
  ReadOnlyError,
  relinkOps,
  runConvertExport,
  runNaturalQuery,
  suggestCues,
  TagLookup,
  tagOps,
  type EditOp,
  type LibraryEditor,
  type LookupOptions,
  type RekordboxLibrary,
  type TagField,
  type Track,
} from '@rekordbox-companion/core';
import type { DjToolContext } from './dj-tools.js';
import { guardEdit, planModel, previewUi, type ToolResult } from './edit-tools.js';

export interface LibraryToolDeps extends DjToolContext {
  getEditor: () => Promise<LibraryEditor>;
  /** Companion folder (settings and the lookup cache) */
  dir: string;
  log?: (msg: string) => void;
  volumeRoots?: string[];
  home?: string;
  lookupFetch?: LookupOptions['fetchImpl'];
}

/** Rows shown to Claude per list; the counts are always complete. */
const ROWS = 60;
const name = (t: { artist: string; title: string }): string => (t.artist ? `${t.artist} – ${t.title}` : t.title);
const time = (ms: number): string => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const appEnum = z.enum(['serato', 'traktor', 'engine']);

const pickArgs = {
  playlist: z.string().optional().describe('Only the tracks of this playlist (id or name)'),
  trackIds: z.array(z.string()).max(5000).optional(),
  query: z.string().optional().describe('Only tracks matching a plain-English search, e.g. "house added this month"'),
};

export function registerLibraryTools(server: McpServer, deps: LibraryToolDeps, panelUri: string): void {
  const { ok, fail, withLibrary } = deps;
  const _meta = { ui: { resourceUri: panelUri } };
  const preview = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
  const home = deps.home ?? homedir();
  const outDir = deps.exportDir ?? join(home, 'Music', 'Rekordbox Companion');

  const run = (fn: (lib: RekordboxLibrary) => Promise<ToolResult>): Promise<ToolResult> =>
    withLibrary((lib) =>
      guardEdit(async () => {
        try {
          return await fn(lib);
        } catch (e) {
          if (e instanceof ConvertError || e instanceof LookupError) return fail(e.message);
          throw e;
        }
      }, deps.log),
    );

  /** Previews changes and puts the report next to them. A report still helps when the library can't be changed. */
  const staged = async (report: Record<string, unknown>, ops: EditOp[], title: string): Promise<ToolResult> => {
    if (!ops.length) return ok({ ...report, next: report.next ?? 'Nothing to change.' });
    try {
      const plan = await (await deps.getEditor()).preview(ops);
      const { next, ...rest } = planModel(plan, ROWS);
      return ok({ ...report, ...rest, next: [report.next, next].filter(Boolean).join(' ') }, previewUi(plan, title));
    } catch (e) {
      if (!(e instanceof ReadOnlyError)) throw e;
      return ok({ ...report, next: (e as Error).message });
    }
  };

  const pick = (lib: RekordboxLibrary, a: { playlist?: string; trackIds?: string[]; query?: string }): Track[] | string | null => {
    if (a.trackIds?.length) return a.trackIds.map((id) => lib.track(id)).filter((t): t is Track => !!t);
    if (a.playlist) {
      const p = lib.findPlaylist(a.playlist);
      return p ? lib.playlistTracks(p.id) : `No playlist matches "${a.playlist}".`;
    }
    if (a.query) return runNaturalQuery(lib, a.query, { limit: 5000 }).tracks.map((t) => lib.track(t.id)!);
    return null;
  };

  // ------------------------------------------------------ rescue_missing_files
  registerAppTool(
    server,
    'rescue_missing_files',
    {
      title: 'Find and relink missing files',
      description:
        'Finds tracks Rekordbox shows as missing (the file was moved, renamed or its folder changed), searches the Music folder and the folders the library already uses for them, and previews pointing Rekordbox at the new place. ' +
        'Playlists, cues, grids and ratings stay with the track. Writes NOTHING: apply_library_edit with the returned planId does it. Certain and likely matches are in the preview; "maybe" matches are listed for the user to confirm and pass back in relink. ' +
        'If files are on another drive or in an unusual folder, pass it in folders. Tracks on a drive that is not plugged in are reported, never relinked.',
      inputSchema: z.object({
        folders: z.array(z.string()).max(20).optional().describe('Extra folders to search'),
        trackIds: z.array(z.string()).max(5000).optional().describe('Only check these tracks'),
        relink: z.array(z.object({ trackId: z.string(), path: z.string() })).max(5000).optional().describe('Relink exactly these, without searching (e.g. "maybe" matches the user confirmed)'),
      }),
      annotations: preview,
      _meta,
    },
    async ({ folders, trackIds, relink }) =>
      run(async (lib) => {
        if (relink?.length) {
          const matches: Array<{ track: Track; to: string }> = [];
          const refused: string[] = [];
          for (const r of relink) {
            const track = lib.track(r.trackId);
            const to = cleanUserPath(r.path);
            const why = track ? await checkRelinkTarget(track, to) : 'That track is not in the library.';
            if (why) refused.push(`${track ? name(track) : r.trackId}: ${why}`);
            else matches.push({ track: track!, to });
          }
          return staged({ refused: refused.length ? refused : undefined }, relinkOps(matches), 'Relink moved files');
        }
        const r = await findMovedFiles(lib, { folders: folders?.map(cleanUserPath), trackIds, home });
        const sure = r.matches.filter((m) => m.confidence !== 'maybe');
        const maybe = r.matches.filter((m) => m.confidence === 'maybe');
        const notes: string[] = [];
        if (r.stoppedEarly) notes.push('The search stopped early because there were too many files. Name the folder the music is in to search just that.');
        for (const d of r.offlineDrives) notes.push(`${d.tracks} missing track${d.tracks > 1 ? 's are' : ' is'} on ${d.drive}, which is not plugged in. Plug it in before relinking anything.`);
        return staged(
          {
            checked: r.checked,
            missing: r.missing,
            found: sure.length,
            foldersMoved: r.moves.slice(0, 10),
            matches: sure.slice(0, ROWS).map((m) => ({ id: m.track.id, track: name(m.track), to: m.to, how: m.why })),
            maybe: maybe.slice(0, ROWS).map((m) => ({ trackId: m.track.id, track: name(m.track), path: m.to, why: m.why, others: m.others.length ? m.others : undefined })),
            maybeTotal: maybe.length || undefined,
            alreadyInLibrary: r.alreadyInLibrary.length ? r.alreadyInLibrary.slice(0, ROWS).map((a) => `${name(a.track)}: the file is already in the library as another track (id ${a.existing.id}); merge them with mergeTracks in edit_library`) : undefined,
            notFound: r.notFound.slice(0, ROWS).map((t) => ({ id: t.id, track: name(t) })),
            notFoundTotal: r.notFound.length || undefined,
            searched: r.searched,
            notes: notes.length ? notes : undefined,
            next: !r.missing ? 'No files are missing.' : maybe.length ? 'Ask the user about the "maybe" matches; call this again with relink for the ones they confirm.' : undefined,
          },
          relinkOps(sure),
          'Relink moved files',
        );
      }),
  );

  // -------------------------------------------------------------- suggest_cues
  registerAppTool(
    server,
    'suggest_cues',
    {
      title: 'Suggest cues',
      description:
        "Suggests cue points at the intro, breakdown, drop and outro of each track from Rekordbox's own phrase analysis, on the first beat of the phrase, and previews adding them. " +
        'Writes NOTHING: apply_library_edit with the returned planId does it. Tracks that already have cues are left alone unless addToExisting, and existing cues are never replaced. ' +
        'Tracks need phrase analysis (Rekordbox: Preferences → Analysis → Phrase). Up to 300 tracks a call. For one exact cue use edit_cues.',
      inputSchema: z.object({
        ...pickArgs,
        track: z.string().optional().describe('One track: id or "Artist - Title"'),
        as: z.enum(['hot', 'memory', 'both']).optional().describe('Hot cues (default), memory cues, or both'),
        addToExisting: z.boolean().optional().describe('Also fill free slots on tracks that already have cues'),
        only: z.array(z.string()).optional().describe('Only these kinds: Intro, Drop, Breakdown, Drop 2, Outro, Chorus, Bridge'),
      }),
      annotations: preview,
      _meta,
    },
    async ({ track, as, addToExisting, only, ...which }) =>
      run(async (lib) => {
        let tracks = pick(lib, which);
        if (track) {
          const t = deps.resolveTrack(lib, track);
          if (!t) return fail(`No track matches "${track}".`);
          tracks = [t];
        }
        if (typeof tracks === 'string') return fail(tracks);
        if (!tracks) return fail('Say which tracks: a track, a playlist, or a search such as "added this month".');
        const batch = tracks.filter((t) => t.source !== 'streaming').slice(0, 300);
        const r = await suggestCues(lib, batch, { as, addToExisting, only });
        const count = (reason: string): number | undefined => r.skipped.filter((s) => s.reason === reason).length || undefined;
        const noPhrases = r.skipped.filter((s) => s.reason === 'no-phrases');
        return staged(
          {
            tracks: batch.length,
            suggested: r.suggestions.length,
            suggestions: r.suggestions.slice(0, ROWS).map((s) => ({ id: s.track.id, track: name(s.track), cues: s.cues.map((c) => `${c.slot === 'memory' ? 'memory' : c.slot}: ${c.name} ${time(c.timeMs)} (bar ${c.bar}, ${c.why})`) })),
            alreadyHaveCues: count('has-cues'),
            nothingToAdd: count('nothing-new'),
            needPhraseAnalysis: noPhrases.length ? { count: noPhrases.length, tracks: noPhrases.slice(0, 20).map((s) => name(s.track)) } : undefined,
            notes: tracks.length > batch.length ? [`Only the first ${batch.length} tracks were looked at. Ask again for the rest.`] : undefined,
            next: r.ops.length ? 'These come from phrase analysis, so ask the user to check a few by ear.' : 'Nothing to suggest for these tracks.',
          },
          r.ops,
          'Suggested cues',
        );
      }),
  );

  // -------------------------------------------------------------- look_up_tags
  const lookup = new TagLookup({ dir: deps.dir, fetchImpl: deps.lookupFetch });
  registerAppTool(
    server,
    'look_up_tags',
    {
      title: 'Look up missing tags',
      description:
        'Finds missing years, labels and genres on MusicBrainz, the free music encyclopedia, and previews filling them in. Tags the user already has are never replaced, and nothing is written until apply_library_edit. ' +
        'This sends the artist and title of each looked-up track to musicbrainz.org, so it is OFF until the user agrees: if it says so, explain that in one sentence, ask, and only after a yes call companion_settings with onlineLookup=true. ' +
        'MusicBrainz allows one question a second, so a call covers about 15 tracks; call again with the same arguments to continue (answers are remembered). Show the matched titles so the user can spot a wrong match.',
      inputSchema: z.object({
        ...pickArgs,
        fields: z.array(z.enum(['year', 'label', 'genre'])).min(1).optional().describe('Default: all three'),
        artistGenres: z.boolean().optional().describe("When a release has no genre, use the artist's main genre (rougher; default false)"),
        limit: z.number().int().min(1).max(25).optional().describe('New tracks to ask about in this call (default 15)'),
      }),
      annotations: { ...preview, openWorldHint: true },
      _meta,
    },
    async ({ fields, artistGenres, limit, ...which }) =>
      run(async (lib) => {
        if (onlineLookupBlocked()) return fail('Online tag lookup is switched off on this computer (RBC_ONLINE_LOOKUP=off).');
        if (!readPrefs(deps.dir).onlineLookup) {
          return ok({
            off: true,
            message: 'Online tag lookup is off. When it is on, the artist and title of each track it looks up go to musicbrainz.org, a free non-profit music database. No account, file names, paths or play history are sent.',
            next: 'Ask the user if that is fine. Only if they say yes, call companion_settings with onlineLookup=true, then call look_up_tags again.',
          });
        }
        const picked = pick(lib, which);
        if (typeof picked === 'string') return fail(picked);
        const want: TagField[] = fields ?? ['year', 'label', 'genre'];
        const todo = (picked ?? lib.allTracks()).filter((t) => !t.isSample && t.title && missingTags(t, want).length);
        const max = limit ?? 15;
        const stopAt = Date.now() + 40_000;
        const rows: Array<Record<string, unknown>> = [];
        const nothing: string[] = [];
        const ops: EditOp[] = [];
        let asked = 0;
        let looked = 0;
        let trouble: string | undefined;
        for (const t of todo) {
          const known = await lookup.cached(t);
          if (!known && (asked >= max || Date.now() > stopAt)) break;
          if (looked >= 500) break;
          let r = known?.result ?? null;
          if (!known) {
            asked++;
            try {
              r = await lookup.lookup(t);
            } catch (e) {
              if (!(e instanceof LookupError)) throw e;
              trouble = e.message;
              break;
            }
          }
          looked++;
          const add = r ? tagOps(t, r, want, { artistGenres }) : [];
          ops.push(...add);
          if (add.length) rows.push({ id: t.id, track: name(t), matched: r!.matched, release: r!.release ?? undefined, adds: add.map((o) => ('year' in o ? `year ${o.year}` : 'label' in o ? `label ${o.label}` : 'genre' in o ? `genre ${o.genre}` : '')), page: r!.url });
          else nothing.push(name(t));
        }
        await lookup.save();
        const left = todo.length - looked;
        return staged(
          {
            missingTags: todo.length,
            lookedAt: looked,
            stillToLookUp: left,
            found: rows.slice(0, 100),
            nothingFound: nothing.length ? { count: nothing.length, tracks: nothing.slice(0, 20) } : undefined,
            problem: trouble,
            source: 'MusicBrainz (musicbrainz.org)',
            next: [left && !trouble ? `Call again with the same arguments for the next tracks; the new preview will hold these too, so apply once at the end.` : '', !ops.length && !left ? 'Nothing to fill in.' : ''].filter(Boolean).join(' ') || undefined,
          },
          ops,
          'Fill missing tags',
        );
      }),
  );

  // -------------------------------------------------------- import_dj_library
  registerAppTool(
    server,
    'import_dj_library',
    {
      title: 'Import from Serato, Traktor or Engine DJ',
      description:
        "Brings playlists, cues, loops and ratings from Serato DJ, Traktor Pro or Engine DJ into Rekordbox. Call without app to see which of them are on this computer. With app, it reads that library (never changing it), matches its tracks to Rekordbox's by file, then by artist and title, and previews the changes: " +
        'playlists go in a new folder, cues only onto tracks that have none, ratings only where there is none. Writes NOTHING: apply_library_edit does. ' +
        'Tracks Rekordbox does not have yet go to a rekordbox.xml file that Rekordbox itself imports. Beat grids are not carried over: Rekordbox analyses its own.',
      inputSchema: z.object({
        app: appEnum.optional(),
        path: z.string().optional().describe('Where the library is, if not in the usual place'),
        playlists: z.array(z.string()).optional().describe('Only these playlists, crates or folders (by name)'),
        folderName: z.string().optional().describe('Name of the new Rekordbox folder'),
        cues: z.boolean().optional().describe('Bring cues and loops (default true)'),
        ratings: z.boolean().optional().describe('Bring star ratings (default true)'),
        newTracksFile: z.boolean().optional().describe('Write the rekordbox.xml file for tracks Rekordbox lacks (default false)'),
      }),
      annotations: { ...preview, readOnlyHint: false },
      _meta,
    },
    async ({ app, path, playlists, folderName, cues, ratings, newTracksFile }) =>
      run(async (lib) => {
        if (!app) {
          const found = findDjLibraries({ home, volumeRoots: deps.volumeRoots });
          return ok({
            found: found.map((f) => ({ app: f.app, name: APP_NAMES[f.app], path: f.path, lastChanged: f.modified?.slice(0, 10) })),
            next: found.length ? 'Ask which one to bring in, then call again with app.' : 'No Serato, Traktor or Engine DJ library in the usual places. If there is one, call again with app and its folder as path.',
          });
        }
        const src = await openDjLibrary(app, path, { home, volumeRoots: deps.volumeRoots });
        const plan = await planConvertImport(lib, src, { folderName, only: playlists, cues, ratings });
        const notes = [...src.notes];
        if (plan.cueTracksLeft) notes.push(`${plan.cueTracksLeft} more tracks could not be checked for cues in one go. Apply this, then import again for the rest.`);
        if (plan.hadCues) notes.push(`${plan.hadCues} tracks already have cues in Rekordbox, so those were kept.`);
        if (plan.shiftedCues) notes.push(`${plan.shiftedCues} cues were moved by a few milliseconds onto the Rekordbox beat, because the apps read some files with a small offset.`);
        let file: string | undefined;
        if (newTracksFile && plan.notInLibrary.length) {
          await fsp.mkdir(outDir, { recursive: true });
          const out = await foreignToXml(src, plan.notInLibrary, playlists);
          file = join(outDir, `from-${app}-${new Date().toISOString().slice(0, 10)}.xml`);
          await fsp.writeFile(file, out.xml, 'utf8');
        }
        return staged(
          {
            app: APP_NAMES[app],
            tracks: src.tracks.length,
            matched: plan.matched,
            playlists: plan.playlists,
            tracksGettingCues: plan.cueTracks,
            ratings: plan.ratings,
            notInRekordbox: plan.notInLibrary.length ? { count: plan.notInLibrary.length, examples: plan.notInLibrary.slice(0, 20).map(name) } : undefined,
            newTracksFile: file,
            notes: notes.length ? notes : undefined,
            next: file
              ? `For the new tracks: in Rekordbox, Preferences → Advanced → Database → rekordbox xml, choose the file, then drag them in from "rekordbox xml" in the sidebar.`
              : plan.notInLibrary.length
                ? 'Offer a file with the tracks Rekordbox lacks (newTracksFile=true).'
                : undefined,
          },
          plan.ops,
          `Import from ${APP_NAMES[app]}`,
        );
      }),
  );

  // -------------------------------------------------------- export_dj_library
  server.registerTool(
    'export_dj_library',
    {
      title: 'Export to Serato, Traktor or Engine DJ',
      description:
        'Takes Rekordbox playlists to another DJ app. Traktor: a collection file with playlists, cues, loops and beat grids to import in Traktor. Engine DJ: a file Engine DJ Desktop imports itself, with playlists, cues, loops and grids. ' +
        "Serato: new crates in Serato's folder, planned first and written only with confirm=true; Serato keeps cues inside the audio files, so cues go over only with seratoCopies=true, which puts copies of the MP3s with the cues inside in the export folder. " +
        "The Rekordbox library, the user's audio files and what the other app already has are never changed. Tell the user the nextSteps.",
      inputSchema: z.object({
        app: appEnum,
        playlists: z.array(z.string()).optional().describe('Playlist/folder ids or names; omit for everything'),
        seratoCopies: z.boolean().optional().describe('Serato only: copy the MP3s with cues inside (uses disk space)'),
        confirm: z.boolean().optional().describe('Serato only: write the crates. Without it, only a plan is returned'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ app, playlists, seratoCopies, confirm }) =>
      run(async (lib) => {
        const playlistIds: string[] = [];
        for (const ref of playlists ?? []) {
          const p = lib.findPlaylist(ref);
          if (!p) return fail(`No playlist matches "${ref}".`);
          playlistIds.push(p.id);
        }
        const plan = await planConvertExport(lib, app, { playlistIds: playlistIds.length ? playlistIds : undefined, outDir, seratoCopies, home });
        const report = { app: APP_NAMES[app], playlists: plan.playlists, tracks: plan.tracks.length, notes: plan.notes.length ? plan.notes : undefined };
        if (app === 'serato' && !confirm) {
          const sizes = await Promise.all(plan.copies.map((c) => fsp.stat(c.track.path).then((s) => s.size, () => 0)));
          return ok({
            ...report,
            crates: plan.files.length,
            copies: plan.copies.length ? { count: plan.copies.length, space: gb(sizes.reduce((a, b) => a + b, 0)), folder: outDir } : undefined,
            next: 'Nothing was written. Show the user this plan; if they agree and Serato is closed, call again with the same arguments and confirm=true.',
          });
        }
        // Serato's own folder can be on a USB drive, so the switch covers it too.
        if (app === 'serato' && (await deps.getEditor()).readOnly) throw new ReadOnlyError();
        const r = await runConvertExport(lib, plan);
        return ok({
          ...report,
          done: true,
          files: r.files.length > 5 ? { count: r.files.length, first: r.files.slice(0, 5) } : r.files,
          copied: plan.copies.length ? r.copied : undefined,
          copiedWithoutCues: r.withoutCues.length ? r.withoutCues.slice(0, 20) : undefined,
          couldNotCopy: r.failed.length ? r.failed.slice(0, 20) : undefined,
          nextSteps: plan.nextSteps,
        });
      }),
  );
}

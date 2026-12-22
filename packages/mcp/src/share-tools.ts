/**
 * Things to post: dj_wrapped (a year in review), share_set (a page and
 * tracklists for a set) and health_score (a library score with a
 * before-and-after image). They write files to the export folder and never
 * upload anything.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import {
  buildTracklist,
  clockTime,
  compareHealth,
  defaultWrappedYear,
  DjBrain,
  djWrapped,
  formatTracklist,
  healthCard,
  HealthLog,
  libraryHealthScore,
  parseClock,
  pickBaseline,
  PLAYED_FRACTION,
  renderCardPage,
  renderSetPage,
  setCard,
  TRACKLIST_FORMATS,
  webLink,
  wrappedCaption,
  wrappedCards,
  wrappedYears,
  writeAtomic,
  type Track,
  type TracklistFormat,
} from '@rekordbox-companion/core';
import type { DjToolContext } from './dj-tools.js';
import { setTracks } from './gig-tools.js';

const writesFiles = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const story = z.boolean().optional().describe('Tall 1080×1920 images for Stories, Reels and TikTok (default 1080×1350 for a feed post)');
const djName = z.string().max(60).optional().describe('DJ name to put on the images');

const FORMAT_NAMES: Record<TracklistFormat, string> = { youtube: 'YouTube chapters', mixcloud: 'Mixcloud', '1001tracklists': '1001Tracklists' };
/** Longer than any set; stops a whole-collection playlist from being turned into a page by accident. */
const MAX_SET_TRACKS = 300;
/** Tracklists up to this size are also returned in the reply, ready to paste. */
const MAX_INLINE_CHARS = 9000;

function label(t: { artist: string; title: string }): string {
  return t.artist ? `${t.artist} – ${t.title}` : t.title;
}

function fileName(s: string): string {
  return s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 80) || 'set';
}

/** Rekordbox names sessions "HISTORY 2026-12-12 (2)"; keep only what the DJ added. */
function sessionTitle(name: string): string {
  return name.replace(/^\s*(history)?\s*\d{4}-\d{2}-\d{2}\s*(\(\d+\))?/i, '').trim() || 'DJ set';
}

export function registerShareTools(server: McpServer, ctx: DjToolContext): void {
  const { withLibrary, ok, fail, uiMeta } = ctx;
  const outDir = () => ctx.exportDir ?? join(homedir(), 'Music', 'Rekordbox Companion');
  const save = async (name: string, content: string): Promise<string> => {
    const file = join(outDir(), name);
    await writeAtomic(file, content);
    return file;
  };

  // ---------------------------------------------------------------- dj_wrapped
  registerAppTool(
    server,
    'dj_wrapped',
    {
      title: 'DJ Wrapped',
      description:
        'DJ Wrapped: the DJ\'s year as a set of images to post, made from their Rekordbox play history. Hours on the decks, most played tracks, genres and artists, key wheel, busiest month, a DJ personality and one summary image. ' +
        'Use for "wrapped", "year in review", "my year in numbers". For one gig use gig_insights; for trends over time use set_history. ' +
        'Saves a page with a "Save as PNG" button per image and returns a caption. Ask for a DJ name if you don\'t know it, but don\'t wait for one.',
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).optional().describe('Default: this year (in January, last year)'),
        djName,
        story,
      }),
      annotations: writesFiles,
      _meta: uiMeta,
    },
    async ({ year, djName: name, story: tall }) =>
      withLibrary(async (lib) => {
        const brain = DjBrain.for(lib);
        const years = wrappedYears(brain);
        const y = year ?? defaultWrappedYear(brain);
        const w = y === null ? null : djWrapped(brain, y);
        if (!w) {
          return years.length
            ? fail(`No sessions in ${y}. There is history for ${years.join(', ')}.`)
            : ok({ note: 'There is no play history to wrap up yet. Rekordbox records a session when you play in Performance mode, or when you import the history from a USB stick you played from.' });
        }
        const cards = wrappedCards(w, { djName: name, story: tall });
        const title = `DJ Wrapped ${w.year}`;
        const pageFile = await save(`${title}.html`, renderCardPage(name ? `${name}: ${title}` : title, cards));
        const caption = wrappedCaption(w);
        const hours = Math.max(1, Math.round(w.minutes / 60));
        return ok(
          {
            year: w.year,
            hoursOnTheDecks: hours,
            sessions: w.sessions,
            sessionsYearBefore: w.previousSessions ?? undefined,
            tracksPlayed: w.plays,
            differentTracks: w.uniqueTracks,
            newToYourSets: w.newTracks ?? undefined,
            topTracks: w.topTracks.map((t) => `${label(t.track)} (${t.sessions} sets)`),
            topArtists: w.topArtists.map((a) => `${a.artist} (${a.plays} plays)`),
            topGenres: w.topGenres.map((g) => `${g.genre} ${g.pct}%`),
            homeKey: w.topKey?.camelot,
            averageBpm: w.bpm.average,
            energy: w.energy,
            smoothMixesPct: w.smoothness,
            sessionsPerMonth: w.months,
            longestSet: w.longest,
            favouriteMix: w.signatureMix ? `${label(w.signatureMix.from)} → ${label(w.signatureMix.to)} (${w.signatureMix.times}×)` : undefined,
            personality: `${w.personality.name}: ${w.personality.tagline} (${w.personality.why})`,
            otherYears: years.filter((x) => x !== w.year),
            caption,
            pageFile,
            note: 'Open the page in a browser to save the images as PNG. Hours are an estimate from track lengths. Sessions with fewer than three tracks are not counted.',
          },
          { view: 'share', title, subtitle: `${w.personality.name}: ${w.personality.tagline}`, cards, texts: [{ name: 'Caption', text: caption }], pageFile, say: `${hours} hours, ${w.sessions} sessions, and you're ${w.personality.name}.` },
        );
      }),
  );

  // ----------------------------------------------------------------- share_set
  registerAppTool(
    server,
    'share_set',
    {
      title: 'Share a set',
      description:
        'Makes everything needed to post a set: a web page (energy curve, tracklist, link to the recording) with an image, and tracklists with start times in the format YouTube chapters, Mixcloud and 1001Tracklists expect. ' +
        'Works for a past gig (session), a saved set, a playlist or track ids; defaults to the last gig. ' +
        'Start times come from when Rekordbox logged each track; otherwise they are estimated, and recordingLength makes them fit the recording. Tell the user when times are estimated. Paste the tracklist they asked for in the reply, in a code block. ' +
        'hide shows a track as "ID - ID" for unreleased music.',
      inputSchema: z.object({
        session: z.string().optional().describe('Past gig: id, date (YYYY-MM-DD) or "last"'),
        setId: z.string().optional(),
        trackIds: z.array(z.string()).optional(),
        playlist: z.string().optional(),
        formats: z.array(z.enum(['page', ...TRACKLIST_FORMATS])).optional().describe('What to make (default: everything)'),
        title: z.string().max(120).optional().describe('Name of the set'),
        djName,
        venue: z.string().max(80).optional(),
        date: z.string().max(40).optional().describe('YYYY-MM-DD; default: the date of the gig'),
        description: z.string().max(1000).optional().describe('A line or two about the set, for the page'),
        link: z.string().optional().describe('Link to the recording. With a YouTube link, each start time on the page jumps to that moment'),
        recordingLength: z.string().optional().describe('Length of the recording, e.g. "1:02:30" or "90m"'),
        introLength: z.string().optional().describe('How far into the recording the first track starts, e.g. "0:45"'),
        hide: z.array(z.number().int().min(1)).optional().describe('Positions to show as "ID - ID" (1 = first track)'),
        story,
      }),
      annotations: writesFiles,
      _meta: uiMeta,
    },
    async (a) =>
      withLibrary(async (lib) => {
        const brain = DjBrain.for(lib);
        const recordingSec = a.recordingLength ? parseClock(a.recordingLength) : undefined;
        const offsetSec = a.introLength ? parseClock(a.introLength) : undefined;
        if (recordingSec === null || offsetSec === null) return fail('Write lengths like "1:02:30", "62:30" or "90m".');
        if (recordingSec !== undefined && recordingSec <= (offsetSec ?? 0)) return fail('The recording has to be longer than its intro.');
        if (a.link && !webLink(a.link)) return fail('The link to the recording should start with https://.');

        let name: string;
        let tracks: Track[];
        let date = a.date;
        let playTimes: Array<number | null> | undefined;
        const wantsGig = a.session || (!a.setId && !a.trackIds?.length && !a.playlist && brain.sessions.length > 0);
        if (wantsGig) {
          const s = brain.findSession(a.session ?? 'last');
          if (!s) return fail(`No gig matches "${a.session}".`);
          const times = await lib.historyPlayTimes(s.session.id);
          // Sampler sounds land in the history too, but nobody lists them.
          const keep = s.tracks.map((t) => !t.isSample);
          tracks = s.tracks.filter((_, i) => keep[i]);
          playTimes = times.length === s.tracks.length ? times.filter((_, i) => keep[i]) : undefined;
          name = sessionTitle(s.session.name);
          date ??= s.session.date ?? undefined;
        } else {
          const got = await setTracks(ctx, lib, a);
          if (typeof got === 'string') return fail(got);
          ({ name, tracks } = got);
        }
        if (!tracks.length) return fail('That set has no tracks in this library.');
        if (tracks.length > MAX_SET_TRACKS) return fail(`That is ${tracks.length} tracks, which is more than one set. Pick a set or a gig with up to ${MAX_SET_TRACKS}.`);
        const badHide = a.hide?.filter((n) => n > tracks.length) ?? [];
        if (badHide.length) return fail(`This set has ${tracks.length} tracks, so there is no track ${badHide.join(', ')} to hide.`);

        const title = a.title ?? name;
        const list = buildTracklist(tracks, { playTimes, recordingSec, offsetSec, hide: a.hide });
        const lastTrack = tracks[tracks.length - 1]!;
        const lengthSec = recordingSec ?? list.entries[list.entries.length - 1]!.startSec + (lastTrack.durationSec || 300) * PLAYED_FRACTION;
        const formats = new Set(a.formats?.length ? a.formats : (['page', ...TRACKLIST_FORMATS] as const));
        const base = fileName(date ? `${title} ${date}` : title);
        const warnings = [...list.warnings];

        const data = {
          title,
          djName: a.djName,
          venue: a.venue,
          date,
          description: a.description,
          link: a.link,
          list,
          lengthSec,
          tracks: tracks.map((t) => ({ bpm: t.bpm, camelot: t.camelot, energy: brain.energy(t).level })),
        };
        const card = setCard(data, { story: a.story });
        const pageFile = formats.has('page') ? await save(`${base}.html`, renderSetPage(data, card)) : undefined;
        const texts: Array<{ name: string; text: string; file: string }> = [];
        for (const f of TRACKLIST_FORMATS) {
          if (!formats.has(f)) continue;
          const out = formatTracklist(list, f);
          warnings.push(...out.warnings);
          texts.push({ name: FORMAT_NAMES[f], text: out.text, file: await save(`${base} - ${FORMAT_NAMES[f]}.txt`, out.text) });
        }
        const inline = texts.reduce((n, x) => n + x.text.length, 0) <= MAX_INLINE_CHARS;
        const timing = { history: 'from when Rekordbox logged each track', scaled: 'estimated, fitted to the recording', estimate: 'estimated from track lengths' }[list.timing];
        return ok(
          {
            title,
            date,
            tracks: tracks.length,
            length: clockTime(lengthSec),
            startTimes: timing,
            warnings: warnings.length ? warnings : undefined,
            tracklists: texts.map((x) => ({ for: x.name, file: x.file, ...(inline ? { text: x.text } : {}) })),
            pageFile,
            note: pageFile ? 'The page is one HTML file: open it to check it and save the image, then upload it to any web host (GitHub Pages, Netlify Drop or your own site) to get a link. Nothing was uploaded.' : undefined,
          },
          { view: 'share', title, subtitle: `${tracks.length} tracks · ${clockTime(lengthSec)} · start times ${timing}`, cards: formats.has('page') ? [{ ...card, id: base }] : [], texts, pageFile, say: `Your ${tracks.length}-track set is ready to post.` },
        );
      }),
  );

  // -------------------------------------------------------------- health_score
  registerAppTool(
    server,
    'health_score',
    {
      title: 'Library health score',
      description:
        'Scores the library out of 100 for how gig-ready it is (missing files, analysis, duplicates, cues on tracks you play, keys, BPMs, genres, audio quality), says what to fix first and how many points each fix adds, and makes an image to share. ' +
        'Remembers earlier scores, so running it again after tidying up gives a before-and-after image. For the actual lists of tracks to fix, use library_health.',
      inputSchema: z.object({
        since: z.string().optional().describe('What to compare with: "first" (default), "last", or a date (YYYY-MM-DD)'),
        checkFiles: z.boolean().optional().describe('Look for missing audio files (default true; turn off if it is slow)'),
        djName,
        story,
      }),
      annotations: writesFiles,
      _meta: uiMeta,
    },
    async ({ since, checkFiles, djName: name, story: tall }) =>
      withLibrary(async (lib) => {
        if (since && since !== 'first' && since !== 'last' && !/^\d{4}-\d{2}-\d{2}$/.test(since)) return fail('since should be "first", "last" or a date like 2026-05-31.');
        const h = await libraryHealthScore(lib, { checkFiles });
        if (!h.parts.length) return ok({ note: h.notes[0] });
        const log = new HealthLog(ctx.store.dir, lib.location.dbPath);
        const baseline = pickBaseline(await log.list(), since);
        const cmp = baseline ? compareHealth(baseline, h) : null;
        await log.add(h);
        const card = healthCard(h, cmp, { djName: name, story: tall });
        const pageFile = await save('Library health.html', renderCardPage('Library health', [card]));
        const fixes = h.parts.filter((p) => p.fix).sort((x, y) => y.gain - x.gain);
        return ok(
          {
            score: h.score,
            grade: h.grade,
            tracks: h.tracks,
            compared: cmp
              ? { since: cmp.since.slice(0, 10), before: cmp.before, now: cmp.after, changes: cmp.parts.filter((p) => p.before !== p.after).map((p) => `${p.label}: ${p.before} → ${p.after}`) }
              : baseline
                ? `Nothing has changed since ${baseline.at.slice(0, 10)}.`
                : 'First score. Run this again after tidying up to get a before-and-after image.',
            fixFirst: fixes.map((p) => ({ what: p.label, score: p.score, pointsToWin: p.gain, how: p.fix })),
            notes: h.notes.length ? h.notes : undefined,
            pageFile,
            note: 'Open the page in a browser to save the image as PNG. Nothing in the library was changed.',
          },
          {
            view: 'share',
            title: cmp ? `${cmp.before} → ${cmp.after}: ${h.grade}` : `${h.score}/100: ${h.grade}`,
            subtitle: h.notes[0] ?? '',
            cards: [card],
            fixes: fixes.slice(0, 5).map((p) => ({ label: p.label, gain: p.gain, fix: p.fix })),
            pageFile,
            say: `Your library scores ${h.score} out of 100${cmp ? `, ${cmp.after >= cmp.before ? 'up' : 'down'} from ${cmp.before}` : ''}.`,
          },
        );
      }),
  );

  server.registerPrompt(
    'my-dj-wrapped',
    { title: 'My DJ Wrapped', description: 'My year behind the decks, ready to post', argsSchema: z.object({ name: z.string().optional().describe('Your DJ name') }) },
    ({ name }) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text: `Make my DJ Wrapped with dj_wrapped${name ? ` (DJ name: ${name})` : ''} and tell me the highlights in a few fun lines. Then tell me where to find the images.` } }] }),
  );
}

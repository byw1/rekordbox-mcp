/**
 * Ease-of-use tools for non-technical DJs: the first-run welcome tour,
 * switching between libraries and USB sticks, and panel/reply preferences
 * (booth theme, short voice-friendly replies).
 */
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';
import {
  chooseLibrary,
  cleanUserPath,
  DEMO_NOTE,
  demoChoice,
  diagnoseSetup,
  ensureDemoLibrary,
  findLibraries,
  isDemoLibrary,
  locateDevice,
  readPrefs,
  updatePrefs,
  withFix,
  type CompanionPrefs,
  type LibraryChoice,
  type RekordboxLibrary,
} from '@rekordbox-companion/core';

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export interface EaseToolDeps {
  getLibrary: () => Promise<RekordboxLibrary>;
  /** Shared companion folder (prefs, library choice) */
  dir: string;
  /** The "library location" setting, if any */
  libraryPath: string | null;
  /** Re-opens the library after the DJ picks another one */
  switchLibrary: (dbPath: string | null) => Promise<void>;
  /** Where to look for drives (tests) */
  volumeRoots?: string[];
}

const ok = (model: unknown, ui?: Record<string, unknown>): ToolResult => ({
  content: [{ type: 'text', text: typeof model === 'string' ? model : JSON.stringify(model) }],
  ...(ui ? { structuredContent: ui } : {}),
});

/** Things to try on the tour. Each one is a message the panel can send to Claude for the DJ. */
export const TOUR = [
  { id: 'overview', icon: '📚', title: 'See your library', ask: 'Give me an overview of my Rekordbox library.' },
  { id: 'next', icon: '🎚️', title: 'What mixes next?', ask: 'What mixes well after the last track I played?' },
  { id: 'set', icon: '📈', title: 'Plan a set', ask: 'Build me a 60-minute warm-up set from my library.' },
  { id: 'gig', icon: '🔁', title: 'Review your last gig', ask: 'Review my last gig: how did the energy flow and which mixes were rough?' },
  { id: 'tidy', icon: '🧹', title: 'Tidy up', ask: 'Check my library for duplicates and problems, and tell me what to fix first.' },
] as const;

export function registerEaseTools(server: McpServer, deps: EaseToolDeps, panelUri: string): void {
  const uiMeta = { ui: { resourceUri: panelUri } };
  const settingsWrite = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

  async function tryLibrary(): Promise<RekordboxLibrary | null> {
    try {
      return await deps.getLibrary();
    } catch {
      return null;
    }
  }

  async function libraryList(): Promise<Array<LibraryChoice & { active: boolean }>> {
    const lib = await tryLibrary();
    const activePath = lib?.location.device?.root ?? lib?.location.dbPath ?? null;
    const list = findLibraries({ dir: deps.dir, override: deps.libraryPath, volumeRoots: deps.volumeRoots });
    list.push(demoChoice());
    if (activePath && !list.some((l) => l.id === activePath)) {
      list.unshift({ id: activePath, name: 'Current library', kind: 'computer', path: activePath, browseOnly: false, modified: null, found: 'chosen' });
    }
    return list.map((l) => ({ ...l, active: l.id === activePath }));
  }

  /** A library the DJ pointed at directly (a folder with master.db, or master.db itself). */
  function fromPath(input: string): (LibraryChoice & { active: boolean }) | undefined {
    const p = cleanUserPath(input);
    const db = p.toLowerCase().endsWith('.db') ? p : join(p, 'master.db');
    if (!existsSync(db)) {
      const usb = locateDevice(p)?.device;
      return usb && { id: usb.root, name: `USB: ${basename(usb.root)}`, kind: 'usb', path: usb.root, browseOnly: process.platform !== 'linux', modified: null, found: 'chosen', active: false };
    }
    return { id: db, name: basename(dirname(db)) || db, kind: 'computer', path: db, browseOnly: false, modified: null, found: 'chosen', active: false };
  }

  // ------------------------------------------------------------------ welcome
  registerAppTool(
    server,
    'welcome',
    {
      title: 'Welcome tour',
      description:
        'First-run welcome: finds the Rekordbox library, shows that it works, lets the DJ pick the panel look, and offers a short tour of things to try. ' +
        'Call it the first time the user uses Rekordbox Companion, when they ask how to get started or what it can do, or when they say "show me the tour". ' +
        'Pass done=true when the user finishes or skips the tour.',
      inputSchema: z.object({ done: z.boolean().optional().describe('Mark the tour as finished') }),
      annotations: settingsWrite,
      _meta: uiMeta,
    },
    async ({ done }) => {
      if (done) {
        const prefs = await updatePrefs({ onboardedAt: new Date().toISOString() }, deps.dir);
        return ok({ done: true, message: "You're all set. Ask anything about your library." }, { view: 'welcome', step: 'done', prefs });
      }
      const lib = await tryLibrary();
      const report = await diagnoseSetup({ library: lib, path: deps.libraryPath, companionDir: deps.dir });
      const prefs = readPrefs(deps.dir);
      const libraries = await libraryList();
      const problem = report.problem ? withFix(report.problem) : null;
      const model = {
        libraryConnected: report.ok,
        headline: report.headline,
        ...(problem ? { problem: `${problem.title} ${problem.fix}`.trim() } : {}),
        otherLibraries: libraries.filter((l) => !l.active).map((l) => l.name),
        ...(isDemoLibrary(lib?.location.dbPath) ? { demo: DEMO_NOTE } : {}),
        thingsToTry: TOUR.map((t) => t.ask),
        next: report.ok
          ? 'The panel shows a short tour. Tell the user in one or two friendly sentences that their library is connected and suggest one thing to try.'
          : 'Explain the problem and the fix in plain words; the panel has a button for it. If they have no Rekordbox library here, offer the demo library: switch_library with use="demo".',
      };
      return ok(model, {
        view: 'welcome',
        step: report.ok ? 'tour' : 'setup',
        ok: report.ok,
        headline: report.headline,
        problem,
        stats: report.stats ? { tracks: report.stats.tracks, playlists: report.stats.playlists, totalHours: report.stats.totalHours, historySessions: report.stats.historySessions } : null,
        libraries,
        demo: isDemoLibrary(lib?.location.dbPath),
        tour: TOUR,
        prefs,
      });
    },
  );

  // ----------------------------------------------------------- switch_library
  registerAppTool(
    server,
    'switch_library',
    {
      title: 'Choose library',
      description:
        'Lists every Rekordbox library this computer can see (the main one, libraries on external drives, and exported USB/SD sticks) and switches between them. ' +
        'Without "use", shows the list. With "use" (an id from the list, "demo" for a made-up library to try things on without Rekordbox, or "auto" to go back to finding it automatically), opens that library for every later question. ' +
        'USB sticks can be browsed with usb_library; only on Linux can one be opened here as the (read-only) library.',
      inputSchema: z.object({ use: z.string().optional().describe('Library id from the list, a folder containing master.db, "demo", or "auto"') }),
      annotations: settingsWrite,
      _meta: uiMeta,
    },
    async ({ use }) => {
      let note: string | undefined;
      if (use) {
        if (use === 'auto') {
          await chooseLibrary(null, deps.dir);
          await deps.switchLibrary(null);
          note = 'Back to finding the library automatically.';
        } else {
          const all = await libraryList();
          const pick = all.find((l) => l.id === use || l.name.toLowerCase() === use.toLowerCase() || (l.kind === 'demo' && use.toLowerCase() === 'demo')) ?? fromPath(use);
          if (!pick) {
            const problem = withFix({ code: 'library-not-listed', title: `There is no library called "${use}" on this computer right now.`, fix: 'If it is on a drive, plug the drive in, then choose it from the list.' });
            return { ...ok(`${problem.title} ${problem.fix}`), isError: true, structuredContent: { view: 'problem', problem: { ...problem, action: { label: 'Show libraries', tool: 'switch_library' } } } };
          }
          if (pick.browseOnly) {
            return ok(
              { usb: pick.path, message: `${pick.name} is a USB export for CDJs. Use usb_library with drive "${pick.path}" to browse it; your main library stays as it is.` },
              { view: 'libraries', libraries: all, note: `${pick.name} is a USB stick for CDJs: you can browse it, but your main library stays as it is.`, browse: pick.path },
            );
          }
          if (pick.kind === 'demo') await ensureDemoLibrary();
          await chooseLibrary(pick.path, deps.dir);
          await deps.switchLibrary(pick.path);
          note = pick.kind === 'demo' ? `Now using the demo library. ${DEMO_NOTE}` : `Now using ${pick.name}.`;
        }
      }
      const libraries = await libraryList();
      const lib = await tryLibrary();
      const active = libraries.find((l) => l.active);
      return ok(
        {
          ...(note ? { result: note } : {}),
          active: active ? { id: active.id, name: active.name, tracks: lib?.stats().tracks ?? null } : null,
          libraries: libraries.map((l) => ({ id: l.id, name: l.name, kind: l.kind, browseOnly: l.browseOnly, active: l.active })),
        },
        { view: 'libraries', libraries, note: note ?? null, tracks: lib?.stats().tracks ?? null },
      );
    },
  );

  // -------------------------------------------------------- companion_settings
  registerAppTool(
    server,
    'companion_settings',
    {
      title: 'Companion settings',
      description:
        'Shows or changes Rekordbox Companion preferences: theme "booth" (dark, high contrast, big buttons for dark DJ booths) or "auto" (follows Claude), ' +
        'and shortReplies (one-line answers that are easy to glance at or hear while mixing). Use when the user says things like "booth mode", "I\'m mixing", "keep it short" or "normal answers again". ' +
        'onlineLookup allows look_up_tags to ask MusicBrainz about tracks (it sends artist and title to musicbrainz.org). It is off by default: turn it on only after telling the user that and getting a yes.',
      inputSchema: z.object({
        theme: z.enum(['auto', 'booth']).optional(),
        shortReplies: z.boolean().optional(),
        onlineLookup: z.boolean().optional().describe('Allow tag lookup on MusicBrainz. Only true after the user agreed'),
      }),
      annotations: settingsWrite,
      _meta: uiMeta,
    },
    async ({ theme, shortReplies, onlineLookup }) => {
      const patch: Partial<CompanionPrefs> = {};
      if (theme) patch.theme = theme;
      if (shortReplies !== undefined) patch.shortReplies = shortReplies;
      if (onlineLookup !== undefined) patch.onlineLookup = onlineLookup;
      const prefs = Object.keys(patch).length ? await updatePrefs(patch, deps.dir) : readPrefs(deps.dir);
      return ok(
        {
          theme: prefs.theme,
          shortReplies: prefs.shortReplies,
          onlineLookup: prefs.onlineLookup,
          message: `Panel look: ${prefs.theme === 'booth' ? 'booth (dark, big buttons)' : 'follows Claude'}. Short replies: ${prefs.shortReplies ? 'on' : 'off'}. Online tag lookup: ${prefs.onlineLookup ? 'on' : 'off'}.`,
        },
        { view: 'settings', prefs },
      );
    },
  );

  // ------------------------------------------------------------------- prompts
  const prompt = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] });
  server.registerPrompt('get-started', { title: 'Show me around', description: 'Find your library and take the short tour' }, () =>
    prompt("I'm new to Rekordbox Companion. Call welcome and show me around in plain words."),
  );
  server.registerPrompt('booth-mode', { title: "I'm about to play", description: 'Dark panel and one-line answers while mixing' }, () =>
    prompt("I'm about to start mixing. Call companion_settings with theme \"booth\" and shortReplies true, then confirm in one short line."),
  );
}

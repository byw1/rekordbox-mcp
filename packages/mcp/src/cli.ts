/**
 * The `rekordbox-companion` command.
 *
 * - Started by an AI app (no command, input is a pipe), it is the MCP server.
 * - In a terminal it answers questions about the library with no AI at all.
 *
 * Commands run the same tools the AI apps use, in-process, so the answers
 * match. They only read the library. Guide: docs/guide/command-line.md.
 */
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { cleanUserPath, companionDir, demoRequested, demoStateDir, effectiveLibraryPath, ensureDemoLibrary, findLibraries, locateLibrary, RekordboxLibrary, SharedStore, type LibraryChoice, type PlaylistNode } from '@rekordbox-companion/core';
import { APPS, setupText } from './app-setup.js';
import { createServer, VERSION } from './server.js';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const HELP = `Rekordbox Companion ${VERSION}: your Rekordbox library, from the command line or any AI app.

Ask your library (no AI needed)
  search <words>        "deep house 120-124 8A", "never played, 4+ stars"
  track <name>          BPM, key, cues, phrases and playlists of one track
  next [track]          what mixes well after a track (default: your last played)
  mix <track> <track>   where to mix, for how long, and how
  set                   plan a set: --minutes 60 --genre house --venue club --save "Friday"
  similar <track>       tracks that sound alike
  playlists             your playlists
  playlist <name>       the tracks in one
  history [date|last]   your gigs, or what you played at one
  stats                 the size and shape of your library
  health                duplicates and things to tidy up

Set things up
  check                 is my library found and readable?
  libraries             every library and USB stick on this computer
  setup <app>           how to add it to an AI app: ${Object.keys(APPS).join(', ')}
  mcp                   run the MCP server (what AI apps start)

Everything else
  tools                 list every read-only tool
  call <tool> [json]    run one: call search_tracks '{"bpmMin":124,"limit":5}'

Options
  --library <path>      a rekordbox folder, master.db, or USB stick (default: found automatically)
  --limit <n>           how many results
  --json                machine-readable output
  --tools small         mcp/setup: ten simple tools, for local and smaller models
  --read-only           mcp/setup: never offer changes to the library
  --demo                use a made-up library, no Rekordbox needed
  --version, --help
`;

const OPTIONS = {
  library: { type: 'string' },
  limit: { type: 'string' },
  json: { type: 'boolean' },
  tools: { type: 'string' },
  'read-only': { type: 'boolean' },
  demo: { type: 'boolean' },
  minutes: { type: 'string' },
  genre: { type: 'string' },
  playlist: { type: 'string' },
  venue: { type: 'string' },
  from: { type: 'string' },
  save: { type: 'string' },
  energy: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

/** A mistake in what was typed: exit code 2. */
class UsageError extends Error {}
/** The library or a tool said no: exit code 1. */
class ToolError extends Error {}

function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}
type Flags = ReturnType<typeof parse>['values'];

function numberFlag(flags: Flags, name: 'limit' | 'minutes'): number | undefined {
  const v = flags[name];
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--${name} needs a whole number, like --${name} 20.`);
  return n;
}

// ------------------------------------------------------------------ output

function table(rows: string[][], right: number[] = []): string {
  const widths = rows.reduce<number[]>((w, r) => r.map((c, i) => Math.max(w[i] ?? 0, c.length)), []);
  return rows.map((r) => r.map((c, i) => (right.includes(i) ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join('  ').trimEnd()).join('\n');
}

const name = (t: Any): string => (t.artist ? `${t.artist} - ${t.title}` : String(t.title));
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function trackTable(tracks: Any[], extra?: (t: Any) => string): string {
  if (!tracks.length) return 'No tracks.';
  const header = ['#', 'Track', 'BPM', 'Key', 'Length', extra ? 'Why' : 'Genre'];
  return table([header, ...tracks.map((t, i) => [String(i + 1), cut(name(t), 60), String(t.bpm || '-'), t.key ?? '-', t.length ?? '', extra ? extra(t) : t.genre ?? ''])], [0, 2, 4]);
}

function playlistTree(nodes: PlaylistNode[], depth = 0): string[] {
  return nodes.flatMap((n) => [`${'  '.repeat(depth)}${n.kind === 'folder' ? `${n.name}/` : `${n.name}  (${n.trackCount})`}`, ...playlistTree(n.children ?? [], depth + 1)]);
}

function trackText(t: Any): string {
  const facts = [t.bpm && `${t.bpm} BPM`, t.camelot ?? t.key, t.length, t.genre, t.year, t.rating && '★'.repeat(t.rating), t.playCount && `played ${t.playCount}×`].filter(Boolean);
  const out = [name(t), facts.join(' · ')];
  if (t.myTags?.length) out.push(`My Tags: ${t.myTags.join(', ')}`);
  if (t.comment) out.push(`Comment: ${t.comment}`);
  if (t.cues?.length) out.push('', 'Cues', table(t.cues.map((c: Any) => [`  ${c.slot ?? 'memory'}`, c.time, c.comment ?? ''])));
  if (t.phrases?.length) out.push('', 'Phrases', table(t.phrases.map((p: Any) => [`  ${p.label}`, p.start ?? '', `${p.bars} bars`])));
  if (t.playlists?.length) out.push('', `In playlists: ${t.playlists.join(', ')}`);
  if (t.path) out.push('', t.path);
  return out.join('\n');
}

// ------------------------------------------------------------------ commands

interface Context {
  flags: Flags;
  words: string[];
  limit?: number;
  /** Runs a tool and returns its reply: parsed JSON, or the text when it isn't JSON. */
  tool: (tool: string, args?: Any) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  client: Client;
}

/** Each command returns its data (for --json) and the same thing for people. */
type Command = (c: Context) => Promise<{ data: unknown; text: string }>;

function need(c: Context, what: string): string {
  const text = c.words.join(' ').trim();
  if (!text) throw new UsageError(`Say which ${what}, for example: ${what === 'words to search for' ? 'search deep house 120-124' : `"${what}"`}`);
  return text;
}

const COMMANDS: Record<string, Command> = {
  async search(c) {
    const r = await c.tool('find_tracks', { query: need(c, 'words to search for'), limit: c.limit ?? 25 });
    const ignored = r.ignoredWords?.length ? `\nNot understood: ${r.ignoredWords.join(', ')}` : '';
    return { data: r, text: `${trackTable(r.tracks)}\n\n${r.tracks.length} of ${r.total}${r.understood?.length ? ` · ${r.understood.join(' · ')}` : ''}${ignored}` };
  },
  async track(c) {
    const r = await c.tool('get_track', { track: need(c, 'track') });
    return { data: r, text: trackText(r) };
  },
  async next(c) {
    const r = await c.tool('suggest_next_tracks', { track: c.words.join(' ') || 'last', limit: c.limit ?? 10, energy: c.flags.energy, playlist: c.flags.playlist });
    return { data: r, text: `After ${name(r.from)} (${r.from.bpm} BPM, ${r.from.key ?? 'no key'})\n\n${trackTable(r.suggestions, (t) => t.why ?? '')}` };
  },
  async mix(c) {
    if (c.words.length !== 2) throw new UsageError('mix needs two tracks, each in quotes: mix "Bicep - Glue" "Bicep - Opal"');
    const r = await c.tool('plan_transitions', { from: c.words[0], to: c.words[1] });
    const t = r.transitions[0] as Any;
    const rows = [['Keys', t.keys], ['BPM', `${t.bpm} (${t.pitch} pitch)`], ['Start mixing at', t.startMixAt], ['Cue the next at', t.cueNextAt], ['Blend', `${t.blendBars} bars`], ['How', t.technique]];
    return { data: r, text: [`${t.from}\n  into ${t.to}`, '', table(rows.map((x) => x.map(String))), ...(t.tips ?? []).map((x: string) => `\n${x}`)].join('\n') };
  },
  async set(c) {
    const f = c.flags;
    const r = await c.tool('build_set', { durationMin: numberFlag(f, 'minutes'), length: c.limit, genre: f.genre, playlist: f.playlist, venue: f.venue, seed: f.from, name: f.save || undefined, save: f.save !== undefined || undefined });
    const warnings = (r.warnings ?? []).map((w: string) => `\n! ${w}`).join('');
    const saved = r.saved ? `\n\nSaved as "${r.name}": ${r.saved.playlistFile}\nIn Rekordbox: File → Import → Import Playlist.` : '';
    return { data: r, text: `${trackTable(r.tracks, (t) => t.mix ?? 'opener')}\n\n${r.tracks.length} tracks · ${r.playTime} · ${r.fit}% fit${warnings}${saved}` };
  },
  async similar(c) {
    const r = await c.tool('similar_tracks', { track: need(c, 'track'), limit: c.limit ?? 10 });
    const list = (r.tracks ?? r.similar ?? r.matches ?? []) as Any[];
    return { data: r, text: trackTable(list) };
  },
  async playlists(c) {
    const r = (await c.tool('list_playlists')) as PlaylistNode[];
    return { data: r, text: playlistTree(r).join('\n') || 'No playlists.' };
  },
  async playlist(c) {
    const r = await c.tool('get_playlist', { playlist: need(c, 'playlist'), limit: c.limit });
    if (r.folder) return { data: r, text: `${r.folder}/\n${playlistTree(r.contains, 1).join('\n')}` };
    return { data: r, text: `${r.name}\n\n${trackTable(r.tracks)}\n\n${r.summary.tracks} tracks · ${r.summary.duration}` };
  },
  async history(c) {
    const session = c.words.join(' ') || undefined;
    const r = await c.tool('play_history', { session, limit: c.limit });
    if (session) return { data: r, text: `${r.session.name}\n\n${trackTable(r.tracks)}` };
    return { data: r, text: r.sessions.length ? table(r.sessions.map((s: Any) => [s.date ?? '', s.name, `${s.trackCount} tracks`])) : 'No gigs in the history yet.' };
  },
  async stats(c) {
    const r = await c.tool('library_overview');
    const rows = [
      ['Tracks', `${r.tracks.toLocaleString('en-US')} (${r.totalHours} hours)`],
      ['Playlists', String(r.playlists + r.smartPlaylists)],
      ['Gigs', String(r.historySessions)],
      ['BPM', r.bpmRange ? `${r.bpmRange.min} to ${r.bpmRange.max}, usually around ${r.bpmRange.median}` : '-'],
      ['Genres', r.topGenres.slice(0, 5).map((g: Any) => `${g.name} (${g.count})`).join(', ') || '-'],
      ['Not analysed', String(r.unanalysed)],
    ];
    return { data: r, text: table(rows) };
  },
  async health(c) {
    const r = await c.tool('library_health', { limit: c.limit ?? 10 });
    const words = (k: string) => k.replace(/([A-Z])/g, (x) => ` ${x.toLowerCase()}`).replace(/^./, (x) => x.toUpperCase());
    const rows = Object.entries(r.summary as Any).filter(([, v]) => typeof v === 'number').map(([k, v]) => [words(k), String(v)]);
    const fixes = ((r.fixes ?? []) as Any[]).map((f) => `- ${f.title} (${f.count}): ${f.detail}`);
    return { data: r, text: `${table(rows, [1])}${fixes.length ? `\n\nWorth fixing\n${fixes.join('\n')}` : ''}` };
  },
  async check(c) {
    const text = String(await c.tool('check_setup'));
    return { data: { ok: /^Library connected/.test(text), report: text.split('\n') }, text };
  },
  async tools(c) {
    const { tools } = await c.client.listTools();
    const list = tools.filter((t) => t.annotations?.readOnlyHint && t.name !== 'track_preview');
    return { data: list, text: table(list.map((t) => [t.name, cut((t.description ?? '').split(/(?<=\.)\s/)[0]!, 100)])) };
  },
  async call(c) {
    const [tool, json, ...rest] = c.words;
    if (!tool || rest.length) throw new UsageError(`Use it like this: call search_tracks '{"bpmMin":124,"limit":5}'`);
    const { tools } = await c.client.listTools();
    const t = tools.find((x) => x.name === tool);
    if (!t) throw new UsageError(`There is no read-only tool called "${tool}". Run "tools" to see them. Changes to your library are only possible from an AI app, where you confirm each one.`);
    if (!t.annotations?.readOnlyHint) throw new UsageError(`"${tool}" can change things, so it only works from an AI app, where you confirm each change.`);
    let args: Any = {};
    try {
      if (json) args = JSON.parse(json) as Any;
    } catch {
      throw new UsageError(`That isn't valid JSON: ${json}`);
    }
    const r = await c.tool(tool, args);
    return { data: r, text: typeof r === 'string' ? r : JSON.stringify(r, null, 2) };
  },
};

function librariesText(list: LibraryChoice[]): string {
  return list.length ? table(list.map((l) => [l.name, l.kind === 'usb' ? 'USB stick' : l.kind === 'drive' ? 'drive' : 'computer', l.path])) : 'No Rekordbox library found. Run "check" to see why.';
}

/** Opens the server in this process and connects to it. */
async function connect(flags: Flags): Promise<{ client: Client; close: () => Promise<void> }> {
  // An explicit path must be right: never fall back to another library.
  if (flags.library && locateLibrary(flags.library)?.source !== 'override') {
    throw new ToolError(`There is no Rekordbox library at ${flags.library}. Give a "rekordbox" folder, a master.db file or a USB stick exported from Rekordbox.`);
  }
  const demo = demoRequested() && !flags.library;
  const store = new SharedStore(demo ? demoStateDir() : undefined);
  const path = flags.library ?? (demo ? await ensureDemoLibrary() : effectiveLibraryPath(process.env.RBC_LIBRARY_PATH?.trim() || null, store.dir).path);
  let opened: Promise<RekordboxLibrary> | null = null;
  const server = createServer({
    getLibrary: () => (opened ??= RekordboxLibrary.open({ path, cacheDir: join(companionDir(), 'cache') })),
    store,
    libraryPath: path,
    loadPanel: async () => '',
    wholeReplies: true,
  });
  const client = new Client({ name: 'rekordbox-companion-cli', version: VERSION });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b as never), client.connect(a)]);
  return {
    client,
    close: async () => {
      await client.close();
      await opened?.then((lib) => lib.whenIdle(), () => undefined);
    },
  };
}

/** Flags the MCP server itself understands, to repeat in an app's settings. */
function serverFlags(f: Flags): string[] {
  return [...(f.tools ? ['--tools', f.tools] : []), ...(f.library ? ['--library', resolve(cleanUserPath(f.library))] : []), ...(f['read-only'] ? ['--read-only'] : []), ...(f.demo ? ['--demo'] : [])];
}

async function main(argv: string[]): Promise<void> {
  const { values: flags, positionals } = parse(argv);
  if (flags.version) return void process.stdout.write(`${VERSION}\n`);
  const [command, ...words] = positionals;
  if (flags.help || command === 'help' || (!command && process.stdin.isTTY)) return void process.stdout.write(HELP);
  if (flags.tools !== undefined && !['small', 'full'].includes(flags.tools)) throw new UsageError('--tools is "small" or "full".');

  if (flags.demo && flags.library) throw new UsageError('Use --demo or --library, not both.');
  if (flags.demo) process.env.RBC_DEMO = '1';
  if (flags['read-only']) process.env.RBC_READ_ONLY = '1';

  if (!command || command === 'mcp') {
    if (flags.library) process.env.RBC_LIBRARY_PATH = flags.library;
    if (flags.tools) process.env.RBC_TOOLS = flags.tools;
    await import(new URL('./index.mjs', import.meta.url).href);
    return;
  }

  const print = (data: unknown, text: string) => process.stdout.write(`${flags.json ? JSON.stringify(data, null, 2) : text}\n`);
  if (command === 'setup') {
    const app = words[0] ?? '';
    const text = setupText(app, import.meta.url, serverFlags(flags));
    if (!text) throw new UsageError(`Say which app: ${Object.keys(APPS).join(', ')}`);
    return void process.stdout.write(`${text}\n`);
  }
  if (command === 'libraries') {
    const list = findLibraries({ override: flags.library ?? process.env.RBC_LIBRARY_PATH });
    print(list, librariesText(list));
    return;
  }

  const run = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!run) throw new UsageError(`There is no "${command}" command. Run "rekordbox-companion --help" to see them.`);
  const { client, close } = await connect(flags);
  try {
    const { data, text } = await run({
      flags,
      words,
      limit: numberFlag(flags, 'limit'),
      client,
      tool: async (tool, args = {}) => {
        const res = (await client.callTool({ name: tool, arguments: JSON.parse(JSON.stringify(args)) as Any })) as { content: Array<{ text?: string }>; isError?: boolean };
        const reply = res.content[0]?.text ?? '';
        if (res.isError) throw new ToolError(reply.replace(/ \(Call check_setup[^)]*\)/, ''));
        try {
          return JSON.parse(reply);
        } catch {
          return reply;
        }
      },
    });
    print(data, text);
    if (command === 'check' && !(data as { ok: boolean }).ok) process.exitCode = 1;
  } finally {
    await close();
  }
}

// `rekordbox-companion search … | head` closes our output early; that's fine.
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(0);
  throw e;
});

main(process.argv.slice(2)).catch((e: Error) => {
  process.stderr.write(`${e.message}\n`);
  process.exitCode = e instanceof UsageError ? 2 : 1;
});

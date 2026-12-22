/**
 * Makes the server fit the app and the model behind it.
 *
 * - The "small" tool set: ten tools with short descriptions and few arguments,
 *   for local and weaker models. The full set takes about 13,000 tokens before
 *   the user has said a word, which is more than many local models can hold.
 *   Nothing in it can change the Rekordbox library.
 * - Apps without the in-chat panel: some of them hand the panel's data to the
 *   model instead of the short text reply, so it is left out for those.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { getUiCapability } from '@modelcontextprotocol/ext-apps/server';
import * as z from 'zod/v4';

export type ToolSet = 'full' | 'small';

/** Reads the --tools / RBC_TOOLS setting; anything unknown means the full set. */
export function parseToolSet(value: string | undefined): ToolSet {
  return value?.trim().toLowerCase() === 'small' ? 'small' : 'full';
}

/** Characters of JSON per reply in the small set (~1,700 tokens). */
export const SMALL_REPLY_BUDGET = 6_000;

export const SMALL_INSTRUCTIONS =
  "Tools for the user's Rekordbox DJ library. Always use a tool to answer questions about their music; never invent tracks. " +
  'Use find_tracks to search, suggest_next_tracks for what to mix next, build_set to plan a set. ' +
  'Keys are Camelot codes such as 8A. These tools cannot change the library.';

interface SmallTool {
  description: string;
  input: z.ZodObject;
  /** Arguments always passed on to the full tool. */
  fixed?: Record<string, unknown>;
  /** Arguments passed on unless the model gives them. */
  defaults?: Record<string, unknown>;
}

const track = z.string().describe('Track name, "Artist - Title", or id');

/** The small set, by name. Each entry narrows the full tool of the same name. */
export const SMALL_TOOLS: Record<string, SmallTool> = {
  find_tracks: {
    description: 'Search the library in plain words: genre, BPM range, key, artist, rating, "never played". Example: "deep house 120-124 8A".',
    input: z.object({ query: z.string().describe('What to look for'), limit: z.number().optional().describe('How many, default 10') }),
    defaults: { limit: 10 },
  },
  suggest_next_tracks: {
    description: 'Tracks that mix well after a given track, best first.',
    input: z.object({ track: track.describe('The track playing now, or "last" for the last one played'), energy: z.enum(['up', 'down', 'same']).optional() }),
    defaults: { limit: 6 },
  },
  build_set: {
    description: 'Plan a DJ set in playing order.',
    input: z.object({
      durationMin: z.number().optional().describe('Length in minutes'),
      genre: z.string().optional(),
      playlist: z.string().optional().describe('Only use tracks from this playlist'),
      bpmStart: z.number().optional(),
      bpmEnd: z.number().optional(),
      save: z.boolean().optional().describe('true to save it as a playlist file'),
    }),
  },
  get_track: { description: 'Details of one track: BPM, key, cues, phrases, playlists.', input: z.object({ track }) },
  list_playlists: { description: 'All playlists with track counts.', input: z.object({}), fixed: { flat: true } },
  get_playlist: { description: 'Tracks in one playlist.', input: z.object({ playlist: z.string().describe('Playlist name') }), defaults: { limit: 30 } },
  play_history: {
    description: 'Past gigs. Without session: a list of gigs. With session: the tracks played.',
    input: z.object({ session: z.string().optional().describe('"last", or a date like 2026-12-31') }),
    defaults: { limit: 15 },
  },
  now_playing: { description: 'What is playing now and what to play next.', input: z.object({}) },
  library_overview: { description: 'How many tracks, genres, BPM range, biggest playlists.', input: z.object({}) },
  check_setup: { description: 'Checks that the library was found. Use when another tool reports a problem.', input: z.object({}) },
};

type Json = Record<string, unknown>;

/**
 * Forgives the slips small models make in arguments: "5" for 5, "true" for
 * true, 424 for "424", and null or "" for something they meant to leave out.
 */
export function tidyArguments(args: unknown, schema: Json): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args ?? {};
  const props = (schema.properties ?? {}) as Record<string, { type?: string }>;
  const out: Json = {};
  for (const [k, v] of Object.entries(args as Json)) {
    if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) continue;
    const type = props[k]?.type;
    if (typeof v === 'string' && type === 'number' && Number.isFinite(Number(v))) out[k] = Number(v);
    else if (typeof v === 'string' && type === 'boolean' && /^(true|false)$/i.test(v.trim())) out[k] = v.trim().toLowerCase() === 'true';
    else if (typeof v === 'number' && type === 'string') out[k] = String(v);
    else out[k] = v;
  }
  return out;
}

/** The same schema for the model to read, with arguments tidied before they are checked. */
function forgiving(schema: z.ZodObject): z.ZodObject {
  const json = z.toJSONSchema(schema) as Json;
  const std = schema['~standard'];
  return { '~standard': { ...std, jsonSchema: std.jsonSchema, validate: (v: unknown) => std.validate(tidyArguments(v, json)) } } as unknown as z.ZodObject;
}

type Handler = (...a: unknown[]) => Promise<{ content?: Array<{ type: string; text?: string }>; structuredContent?: unknown } | undefined>;
type Register = (name: string, config: Json, handler: Handler) => unknown;

/** From here on, only the small set gets registered on this server, without panels, prompts or resources. */
export function useSmallTools(server: McpServer): void {
  const target = server as unknown as { registerTool: Register; registerPrompt: () => void; registerResource: () => void };
  const original = target.registerTool.bind(server) as Register;
  target.registerPrompt = () => {};
  target.registerResource = () => {};
  target.registerTool = (name, config, handler) => {
    const small = SMALL_TOOLS[name];
    if (!small) return undefined;
    return original(
      name,
      { description: small.description, inputSchema: forgiving(small.input), annotations: config.annotations },
      async (args, ...rest) => {
        const res = await handler({ ...small.defaults, ...(args as Json), ...small.fixed }, ...rest);
        if (!res) return res;
        const { structuredContent: _panel, ...reply } = res;
        void _panel;
        return name === 'build_set' ? { ...reply, content: reply.content?.map(smallSetNote) } : reply;
      },
    );
  };
}

/** The full build_set tells the model to call again with trackIds, which the small one doesn't take. */
function smallSetNote(c: { type: string; text?: string }): { type: string; text?: string } {
  return c.text ? { ...c, text: c.text.replace(/Not saved yet\.[^"]*/, 'Not saved. To keep it, call build_set again with the same options and save=true.') } : c;
}

/** Apps known to have no panel that give the model the panel's data in place of the text reply. */
const TEXT_ONLY_APPS = /^(codex|gemini-cli|claude-code)/i;

type ClientInfo = Parameters<typeof getUiCapability>[0];

/**
 * True for an app that has no panel. Newer apps say who they are with every
 * request (`ctx`), older ones once when they connect.
 */
export function isTextOnly(server: McpServer, ctx: unknown): boolean {
  const envelope = (ctx as { mcpReq?: { envelope?: Record<string, unknown> } } | undefined)?.mcpReq?.envelope;
  const info = (envelope?.['io.modelcontextprotocol/clientInfo'] as { name?: string } | undefined) ?? server.server.getClientVersion();
  const capabilities = (envelope?.['io.modelcontextprotocol/clientCapabilities'] as ClientInfo) ?? server.server.getClientCapabilities();
  return TEXT_ONLY_APPS.test(info?.name ?? '') && !getUiCapability(capabilities);
}

/** Leaves the panel's data out of replies to apps that can't show the panel. */
export function textOnlyReplies(server: McpServer): void {
  const target = server as unknown as { registerTool: Register };
  const original = target.registerTool.bind(server) as Register;
  target.registerTool = (name, config, handler) =>
    original(name, config, async (...a) => {
      const res = await handler(...a);
      if (!res?.structuredContent || !isTextOnly(server, a[a.length - 1])) return res;
      const { structuredContent: _panel, ...reply } = res;
      void _panel;
      return reply;
    });
}

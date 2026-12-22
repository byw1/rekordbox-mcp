/**
 * What a Rekordbox Companion plugin looks like (API version 1).
 *
 * A plugin is a folder with a package.json (who it is and what it may do) and
 * one JavaScript file (what it adds). See docs/guide/plugins.md.
 */
import type { Cue, EditOp, HistorySession, PlaylistNode, PublicTrack, SearchQuery } from '@rekordbox-companion/core';
import type * as z from 'zod/v4';

export const API_VERSION = 1;

/** What a plugin may do. Shown to the DJ before they turn it on. */
export const PERMISSIONS = {
  'library:read': 'Read your library: tracks, playlists, history and cues',
  'library:propose-edit': 'Suggest changes to your library (you still see and confirm every change)',
  'files:export': 'Save files to your Rekordbox Companion music folder',
} as const;

export type Permission = keyof typeof PERMISSIONS;

export type PluginTrack = Readonly<PublicTrack>;

/** A read-only view of the library. Everything returned is a copy: changing it changes nothing. */
export interface ReadonlyLibrary {
  /** Every track except Rekordbox's built-in sampler sounds */
  readonly tracks: readonly PluginTrack[];
  track(id: string): PluginTrack | undefined;
  /** Best match for text like "Artist - Title" */
  find(text: string): PluginTrack | undefined;
  /** Search with the same filters as the search_tracks tool (200 results unless you set limit) */
  search(query: SearchQuery): PluginTrack[];
  playlists(): PlaylistNode[];
  /** Tracks of a playlist by id or name; empty when there is no such playlist */
  playlistTracks(idOrName: string): PluginTrack[];
  /** Past gigs, newest first */
  sessions(): HistorySession[];
  sessionTracks(id: string): PluginTrack[];
  lastPlayed(): PluginTrack | undefined;
  cues(trackId: string): Cue[];
  /** Energy 1–10, the same number Claude and the Stream Deck use */
  energy(track: PluginTrack | string): number;
  /** Tracks that mix well after this one, best first */
  suggestNext(track: PluginTrack | string, opts?: { limit?: number; energy?: 'up' | 'down' | 'same' }): PluginTrack[];
}

/** Small JSON values the plugin wants to remember, shared by both apps. */
export interface PluginState {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

export interface PluginLog {
  info(message: string): void;
  warn(message: string): void;
}

export interface BaseContext {
  library: ReadonlyLibrary;
  state: PluginState;
  log: PluginLog;
}

/** What proposeEdit gives back. Nothing has been written at this point. */
export interface ProposedEdit {
  planId: string;
  summary: string;
  changes: number;
  warnings: string[];
}

export interface ToolContext extends BaseContext {
  /**
   * Previews library changes. The DJ sees them and decides; a plugin can't
   * apply them. Needs the library:propose-edit permission (undefined without
   * it, or when library writing is turned off).
   */
  proposeEdit?(changes: EditOp[]): Promise<ProposedEdit>;
  /** Shows a track list in the chat panel. Return this from run(). */
  showTracks(title: string, tracks: readonly PluginTrack[], note?: string): TrackListResult;
}

export interface TrackListResult {
  readonly kind: 'tracks';
  title: string;
  tracks: readonly PluginTrack[];
  note?: string;
}

export interface PluginTool {
  /** a–z, 0–9 and _. Claude sees it as "<plugin id>__<name>" */
  name: string;
  title: string;
  /** Tell Claude what it does and when to use it */
  description: string;
  input?: z.ZodObject;
  /** Text, any JSON value, or ctx.showTracks(...) */
  run(input: any, ctx: ToolContext): unknown | Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface PluginPrompt {
  name: string;
  title: string;
  description: string;
  /** Argument name → what to type there. All are optional for the DJ. */
  arguments?: Record<string, string>;
  text(args: Record<string, string | undefined>): string;
}

export interface PluginCrate {
  id: string;
  name: string;
  description: string;
  build(library: ReadonlyLibrary): readonly PluginTrack[];
}

export interface PluginSetShape {
  id: string;
  description: string;
  /** Energy (1–10) at progress 0 (first track) to 1 (last track) */
  curve(progress: number): number;
}

export interface PluginExporter {
  id: string;
  title: string;
  description: string;
  /** File ending without the dot, e.g. "txt" */
  extension: string;
  /** Returns the file's contents. The app names and saves the file. */
  write(list: { name: string; tracks: readonly PluginTrack[] }): string | Uint8Array;
}

export interface PluginKeyFace {
  label: string;
  big?: string;
  title?: string;
  sub?: string;
  badge?: string;
  camelot?: string | null;
  /** 0–1, shown as a bar */
  progress?: number;
  muted?: boolean;
  /** Hex colour like #ff5a36 */
  accent?: string;
}

export interface KeyContext extends BaseContext {
  nowPlaying: PluginTrack | null;
  activeSet: { name: string; /** 1 = first track */ position: number; total: number } | null;
}

export interface PluginKey {
  id: string;
  name: string;
  face(ctx: KeyContext): PluginKeyFace;
  /** Return false to flash a warning on the key */
  onTap?(ctx: KeyContext): boolean | void | Promise<boolean | void>;
  onHold?(ctx: KeyContext): boolean | void | Promise<boolean | void>;
}

export interface PluginDefinition {
  tools?: PluginTool[];
  prompts?: PluginPrompt[];
  crates?: PluginCrate[];
  setShapes?: PluginSetShape[];
  exporters?: PluginExporter[];
  streamDeck?: { keys?: PluginKey[] };
}

/** Handed to a plugin that exports a function, so it needs no imports or build step. */
export interface PluginTools {
  z: typeof z;
}

export type PluginModule = PluginDefinition | ((api: PluginTools) => PluginDefinition);

/**
 * The real Rekordbox Companion server, running inside the page: the demo
 * library is built in this tab's memory and a normal MCP client talks to the
 * server through an in-memory connection.
 */
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { demoStateDir, ensureDemoLibrary, LibraryEditor, RekordboxLibrary, SharedStore } from '@rekordbox-companion/core';
import { createServer } from '../../packages/mcp/src/server.js';
import { sayLine } from '../../packages/mcp/src/voice.js';
import { route, type Route, type RouteContext, type Step } from './router.js';

export type Ui = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Ui;
  isError?: boolean;
}

export interface Answer {
  /** What to say when there is no panel, or above it. */
  text: string | null;
  /** The tool calls that led here, in order. */
  steps: Step[];
  /** The result to show in the panel. */
  result: ToolResult | null;
  /** Questions that make sense next. */
  next: string[];
}

const NO_PANEL = new Set(['usage_stats', 'create_diagnostics_report', 'export_to_usb', 'check_setup']);

export class DemoSession {
  private readonly ctx: RouteContext = { trackIds: [], genres: [], playlists: [] };
  private merge: unknown[] = [];

  private constructor(
    private readonly client: Client,
    private readonly lib: RekordboxLibrary,
  ) {}

  static async start(): Promise<DemoSession> {
    const path = await ensureDemoLibrary();
    const lib = await RekordboxLibrary.open({ path });
    const dir = demoStateDir();
    const editor = new LibraryEditor(lib.location, { dir, isRunning: async () => false });
    const server = createServer({
      getLibrary: async () => {
        await lib.refresh();
        return lib;
      },
      getEditor: async () => editor,
      store: new SharedStore(dir),
      exportDir: `${dir}/exports`,
      loadPanel: async () => '',
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b as never);
    const client = new Client({ name: 'live-demo', version: '1.0.0' });
    await client.connect(a);
    const session = new DemoSession(client, lib);
    session.ctx.genres = [...new Set(lib.allTracks().map((t) => t.genre).filter(Boolean))];
    return session;
  }

  /** Calls a tool, as an AI app would. */
  async call(tool: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    if (NO_PANEL.has(tool)) return { content: [{ type: 'text', text: 'This one only works in the installed version.' }], isError: true };
    return (await this.client.callTool({ name: tool, arguments: args })) as unknown as ToolResult;
  }

  async ask(question: string): Promise<Answer> {
    await this.lib.refresh();
    this.ctx.playlists = this.lib.playlistList().filter((p) => p.kind !== 'folder').map((p) => p.name);
    const r = route(question, this.ctx);
    const answer = await this.run(r);
    this.remember(answer.result?.structuredContent);
    return answer;
  }

  private remember(ui: Ui | undefined): void {
    const tracks = (ui?.tracks as Array<{ id: string }> | undefined) ?? (ui?.track ? [ui.track as { id: string }] : []);
    if (tracks.length) this.ctx.trackIds = tracks.map((t) => String(t.id));
  }

  private async run(r: Route): Promise<Answer> {
    if (r.kind === 'say') return { text: r.text, steps: [], result: null, next: ['What mixes after the last track I played?', 'Build me a 60-minute warm-up set'] };
    if (r.kind === 'playlist') return this.playlist(r);
    if (r.kind === 'health') return this.health(r.merge);
    const result = await this.call(r.step.tool, r.step.args);
    return { text: textOf(r.step.tool, result), steps: [r.step], result, next: followUps(r.step.tool, result) };
  }

  private async playlist(r: Extract<Route, { kind: 'playlist' }>): Promise<Answer> {
    const steps: Step[] = [];
    let ids = this.ctx.trackIds.slice(0, r.count);
    if (r.query || !ids.length) {
      const step = { tool: 'find_tracks', args: { query: r.query ?? '4+ stars', limit: Math.min(r.count, 25) } };
      steps.push(step);
      const found = await this.call(step.tool, step.args);
      ids = ((found.structuredContent?.tracks as Array<{ id: string }>) ?? []).slice(0, r.count).map((t) => t.id);
      if (!ids.length) return { text: `No tracks match “${r.query}”, so there is nothing to put in a playlist.`, steps, result: null, next: ['Dark techno 128-134, never played out'] };
    }
    return this.preview([{ op: 'createPlaylist', name: r.name, trackIds: ids }], steps);
  }

  /** Previews changes; the panel's Apply button makes them. */
  private async preview(changes: unknown[], steps: Step[]): Promise<Answer> {
    const step = { tool: 'edit_library', args: { changes } };
    const result = await this.call(step.tool, step.args);
    return { text: textOf(step.tool, result), steps: [...steps, step], result, next: ['Undo that', 'Show the change history'] };
  }

  private async health(merge: boolean): Promise<Answer> {
    const step = { tool: 'library_health', args: { checkFiles: true, mergeDuplicates: true } };
    const result = await this.call(step.tool, step.args);
    const h = JSON.parse(result.content[0]?.text ?? '{}') as Ui;
    this.merge = (h.mergeChanges as unknown[]) ?? [];
    if (merge && this.merge.length) return this.preview(this.merge, [step]);
    return { text: healthText(h), steps: [step], result: null, next: [...(this.merge.length ? ['Merge the duplicates'] : []), 'Show me forgotten tracks'] };
  }
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function healthText(h: Ui): string {
  const s = (h.summary ?? {}) as Ui;
  const dups = (h.duplicates as Ui[]) ?? [];
  const lines = [
    `${plural(s.duplicateGroups ?? 0, 'song')} with duplicate copies${dups[0] ? ` (${dups.slice(0, 2).map((d) => d.song).join(', ')})` : ''}`,
    `${plural(Number(s.missingFiles) || 0, 'track')} whose file is missing${h.missingFiles?.length ? ` (${(h.missingFiles as Ui[]).slice(0, 2).map((t) => `${t.artist} - ${t.title}`).join(', ')}…)` : ''}`,
    `${plural(s.neverPlayed ?? 0, 'track')} never played, ${s.notInAnyPlaylist ?? 0} not in any playlist, ${s.unrated ?? 0} without a rating`,
  ];
  return `Here is what needs attention:\n${lines.map((l) => `• ${l}`).join('\n')}`;
}

/** The line above the panel, or the whole answer when a tool has no panel. */
function textOf(tool: string, r: ToolResult): string | null {
  const ui = r.structuredContent;
  const text = r.content.find((c) => c.type === 'text')?.text ?? 'Something went wrong.';
  if (r.isError || !ui) return !r.isError && tool === 'set_history' ? historyText(JSON.parse(text) as Ui) : text.replace(/ \(Call check_setup[^)]*\)/, '');
  if (ui.view === 'tracks' && tool !== 'suggest_next_tracks') return ui.tracks?.length ? `${plural(Number(ui.total ?? ui.tracks.length), 'track')}. Click one for its waveform, cues and phrases.` : 'Nothing matches. Try fewer words or a wider BPM range.';
  if (ui.view === 'changes') return ui.plan?.changes?.length ? 'Here is what would change. Nothing happens until you press Apply.' : 'There is nothing to change.';
  return sayLine(ui);
}

function historyText(h: Ui): string {
  const lines = [...((h.shifts as string[]) ?? []), ...((h.milestones as Ui[]) ?? []).slice(1).map((m) => String(m.text))];
  return `Your last ${plural(h.sessions ?? 0, 'gig')} (${h.range}):\n${lines.map((l) => `• ${l}`).join('\n')}`;
}

function followUps(tool: string, r: ToolResult): string[] {
  if (r.isError) return ['Give me an overview', 'What mixes after the last track I played?'];
  switch (tool) {
    case 'suggest_next_tracks':
      return ['Take the energy up: what should I play next?', 'Make a playlist called Next up with these'];
    case 'build_set':
      return ['Plan the transitions and explain why they work', 'Make a playlist called Friday with these'];
    case 'plan_transitions':
      return ['Review my last gig', 'Show me forgotten tracks'];
    case 'gig_insights':
      return ['How have my sets changed over time?', 'Build a 90-minute set like my last gig'];
    case 'find_tracks':
    case 'similar_tracks':
      return r.structuredContent?.tracks?.length ? ['Make a playlist called Sunday Sunset with these', 'What sounds like this?'] : ['Deep house 118-122, 4+ stars'];
    case 'undo_library_edit':
      return ['Show the change history', 'Find duplicates and missing files'];
    default:
      return ['What mixes after the last track I played?', 'Dark techno 128-134, never played out'];
  }
}

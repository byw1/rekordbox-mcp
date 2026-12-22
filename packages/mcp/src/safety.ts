/**
 * Two trust features applied to every tool as it is registered:
 *
 * - Read-only mode hides the tools that change a Rekordbox library or a USB
 *   stick. (The core refuses those writes too; hiding them just keeps Claude
 *   from offering something that can't work.)
 * - Beta labels mark features that pass our tests but that too few people
 *   have confirmed on real gear. docs/data/field-tests.json holds the evidence;
 *   a test keeps the two lists the same.
 */
import type { McpServer } from '@modelcontextprotocol/server';

/** Tools that only exist to change a library or a USB stick, previews included. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  'edit_library',
  'retag_tracks',
  'edit_cues',
  'import_rekordbox_xml',
  'apply_library_edit',
  'undo_library_edit',
  'export_to_usb',
]);

/**
 * Tools that stay in read-only mode without their risky half, and whether what
 * is left only reads. The core refuses repair_library's writes; set_plugin can
 * only turn plugins off, which still saves a setting.
 */
const MIXED_TOOLS: ReadonlyMap<string, { readOnlyHint: boolean }> = new Map([
  ['repair_library', { readOnlyHint: true }],
  ['set_plugin', { readOnlyHint: false }],
]);

/** Beta tools and what has not been confirmed yet. */
export const BETA_TOOLS: Readonly<Record<string, string>> = {
  edit_library: 'edited libraries have not been confirmed in the real Rekordbox app by enough people yet',
  retag_tracks: 'edited libraries have not been confirmed in the real Rekordbox app by enough people yet',
  apply_library_edit: 'edited libraries have not been confirmed in the real Rekordbox app by enough people yet',
  edit_cues: 'edited cues have not been confirmed in the real Rekordbox app or on CDJs by enough people yet',
  suggest_cues: 'edited cues have not been confirmed in the real Rekordbox app or on CDJs by enough people yet',
  look_up_tags: 'edited libraries have not been confirmed in the real Rekordbox app by enough people yet',
  rescue_missing_files: 'relinked libraries have not been confirmed in the real Rekordbox app by enough people yet',
  import_dj_library: 'conversions have not been confirmed with the real Serato, Traktor and Engine DJ apps by enough people yet',
  export_dj_library: 'conversions have not been confirmed with the real Serato, Traktor and Engine DJ apps by enough people yet',
  export_to_usb: 'sticks it writes have not been confirmed on real CDJs by enough people yet',
};

export const READ_ONLY_INSTRUCTIONS =
  'READ-ONLY MODE IS ON: the user has switched off every change to their Rekordbox library and USB sticks, so the editing, cue, undo and USB export tools are not available. ' +
  'Ignore any advice to call them. If the user asks for a change, say read-only mode is on and that they can turn it off in Claude under Settings → Extensions → Rekordbox Companion. ' +
  'Offer export_rekordbox_xml instead when it fits: it only writes a separate file. ';

type ToolConfig = { title?: string; description?: string; annotations?: Record<string, unknown> };

/** Wraps server.registerTool. Call it before any tool is registered. */
export function applySafety(server: McpServer, opts: { readOnly: boolean }): void {
  const target = server as unknown as { registerTool: (...a: unknown[]) => unknown };
  const original = target.registerTool.bind(server);
  target.registerTool = (name: unknown, config: unknown, handler: unknown) => {
    const tool = String(name);
    let cfg = config as ToolConfig;
    if (opts.readOnly) {
      if (WRITE_TOOLS.has(tool) || (cfg.annotations?.destructiveHint === true && !MIXED_TOOLS.has(tool))) return undefined;
      const mixed = MIXED_TOOLS.get(tool);
      if (mixed) cfg = { ...cfg, annotations: { ...cfg.annotations, ...mixed, destructiveHint: false } };
    }
    const beta = Object.hasOwn(BETA_TOOLS, tool) ? BETA_TOOLS[tool] : undefined;
    if (beta) cfg = { ...cfg, title: `${cfg.title ?? tool} (beta)`, description: `${cfg.description ?? ''} BETA: ${beta}. Tell the user it is beta the first time you use it in a chat.` };
    return original(name, cfg, handler);
  };
}

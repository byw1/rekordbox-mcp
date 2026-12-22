# RFC 0001: Plugin API

- **Status:** Accepted; Phases 1 and 2 are built (see [As built](#as-built) and the [plugin guide](../guide/plugins.md)). Phase 3 is open for comments in [#10](https://github.com/byw1/rekordbox-mcp/issues/10)
- **Author:** Rekordbox Companion maintainers
- **Created:** 2026-12-16

## As built

Version 1 ships local plugins in both apps. Where it differs from the design below, this list is right:

- **Who a plugin is lives in `package.json`**, not in the code: id (`name`), version, permissions and `apiVersion`. That way the DJ sees what a plugin asks for before any of its code runs.
- **No build step.** A plugin is one `.mjs` file. It can export a function that receives `z`, so it has nothing to import.
- **Turning a plugin on records a fingerprint of its files** in `plugins.json`. If they change, the plugin is off until the DJ turns it on again. The apps' settings screens can't list plugins, so Claude does it (`plugins`, `set_plugin`).
- **State** is in `<companion folder>/plugin-data/<id>.json`, outside the plugin's own folder.
- **Stream Deck keys** all appear as one action, *Plugin Key*, because Stream Deck needs every action listed in the app's manifest.
- **Exports** go to `Music/Rekordbox Companion`, like the built-in ones, and the app names the file.
- **Left out of version 1:** `energyEstimators`, `transitionScorers` and `ctx.sets`. They change results everywhere, so we'd like to see a real plugin that needs them first.
- **Built-in features were not moved into plugins.** Plugin crates and set shapes join the built-in ones where they are used.

## Summary

Let the community add Claude tools, prompts, smart crates, set shapes, energy estimators, export formats and Stream Deck keys **without forking**, while keeping the project's promises: reading never writes, every write is previewed and undoable, nothing leaves the computer unless the DJ opts in.

## Motivation

DJs work in very different ways. A wedding DJ wants request handling and "no explicit lyrics" filters; a techno DJ wants 4-hour journeys and BPM drift charts; a radio DJ wants exact show timings and track lists for licensing. We can't build all of these, and putting all of them in core would make the product harder to use. A small, well-typed plugin API lets each community build what it needs and lets the best ideas graduate into core.

## Goals

1. One plugin package works in **both** apps (Claude extension and Stream Deck plugin) where it makes sense.
2. Plugins get a **read-only** view of the library and can only change it by **proposing** edits through the existing preview → confirm → backup → apply → undo flow.
3. Plugins are **off until the DJ turns them on**, and the DJ sees what each plugin can do before enabling it.
4. The API is stable across patch releases and versioned separately (`apiVersion`).
5. Writing a plugin takes one TypeScript file and no build step beyond `esbuild`.

## Non-goals

- A marketplace or remote installation. Plugins are local folders (or bundled first-party plugins) in v1.
- Running untrusted code safely. Phase 1 and 2 plugins run in-process and must be trusted like any app you install; see *Security* for the path to isolation.

## Design

### Shape of a plugin

```ts
// my-wedding-tools/index.ts
import { definePlugin, z } from '@rekordbox-companion/plugin-api';

export default definePlugin({
  id: 'wedding-tools',               // [a-z0-9-], unique; namespaces everything below
  name: 'Wedding DJ tools',
  version: '1.0.0',
  apiVersion: 1,
  permissions: ['library:read', 'library:propose-edit'],

  tools: [
    {
      name: 'clean_versions',        // exposed to Claude as wedding-tools__clean_versions
      title: 'Find clean versions',
      description: 'For each track in a playlist, finds a clean/radio edit in the library.',
      input: z.object({ playlist: z.string() }),
      readOnly: true,
      async run({ playlist }, ctx) {
        const tracks = ctx.library.playlistTracks(playlist);
        const clean = tracks.map((t) => ctx.library.search({ text: `${t.artist} ${t.title} clean` })[0] ?? null);
        return ctx.result({ pairs: tracks.map((t, i) => ({ original: t, clean: clean[i] })) });
      },
    },
  ],

  crates: [
    { id: 'first-dance', name: 'First dance candidates', build: (lib) => lib.tracks.filter((t) => t.bpm < 100 && t.myTags.includes('Romantic')) },
  ],

  setShapes: [
    { id: 'wedding-night', name: 'Wedding night', curve: (p) => (p < 0.15 ? 3 : p < 0.3 ? 5 : p < 0.85 ? 8 : 6) },
  ],

  streamDeck: {
    keys: [
      { id: 'requests', name: 'Requests', face: (ctx) => ({ title: 'Requests', value: String(ctx.state.get('count') ?? 0) }), onTap: (ctx) => ctx.state.set('count', 0) },
    ],
  },
});
```

### Extension points (v1)

| Point | Signature | Used by |
|---|---|---|
| `tools` | name, description, zod input, `readOnly`, `run(input, ctx)` → result | Claude |
| `prompts` | name, description, arguments, `messages(args)` | Claude |
| `crates` | `build(library) → Track[]` | `smart_crates`, Stream Deck Mix Pick pool |
| `setShapes` | `curve(progress 0..1) → energy 1..10` | `build_set` |
| `energyEstimators` | `(track) → number \| null` (first non-null wins, before the built-in estimate) | `DjBrain` |
| `transitionScorers` | `(a, b, ctx) → { score: -1..1, reason }`, weighted with the built-in score | `suggest_next_tracks`, `build_set` |
| `exporters` | `id, extension, write(tracks, meta) → Uint8Array` (into the companion folder only) | `saved_sets`, Claude |
| `streamDeck.keys` | `face(ctx) → KeyFace`, `onTap`, `onHold`, `onLibraryChange` | Stream Deck |

### The context object

```ts
interface PluginContext {
  library: ReadonlyLibrary;        // tracks, playlists, history, cues, search, suggestNext, brain (all read-only)
  proposeEdit(ops: EditOp[], why: string): Promise<EditPreview>; // goes through LibraryEditor; DJ must confirm
  sets: ReadonlySharedStore;       // saved sets and the active set
  state: PluginState;              // small JSON key/value store in companion/plugins/<id>/state.json
  log: Logger;                     // stderr / Stream Deck log, prefixed with the plugin id
  result(model: unknown, ui?: PanelPayload): ToolResult;
}
```

`ReadonlyLibrary` is a frozen facade over `RekordboxLibrary`; it does not expose `MemoryDatabase` or file paths of the library itself. `query_library`-style raw SQL stays a core tool.

### Packaging and discovery

- A plugin is a folder containing `package.json` with a `"rekordboxCompanion": { "entry": "dist/index.js", "apiVersion": 1 }` field and a single bundled ESM entry.
- Locations: first-party plugins bundled in the apps (`packages/plugins/*`), and local plugins in `<companion folder>/plugins/<id>/`.
- Both apps read `<companion folder>/plugins.json` (`{ "enabled": ["wedding-tools"] }`). Claude's extension settings and the Stream Deck settings panel show the list, each plugin's permissions, and an on/off switch.
- Tool names are prefixed `<plugin-id>__` so they never collide with core tools.

### Permissions

| Permission | Grants |
|---|---|
| `library:read` | `ctx.library`, `ctx.sets` |
| `library:propose-edit` | `ctx.proposeEdit` (still previewed and confirmed by the DJ) |
| `files:export` | `exporters`, writing only inside the companion folder |
| `network` | Nothing in v1. Reserved; any network access needs a future RFC and an explicit per-plugin opt-in. |

Permissions are declared, shown to the DJ, and enforced by the facade (a plugin without `library:propose-edit` gets a `ctx` without it). In Phases 1–2 this is a guard against mistakes, not a sandbox.

### Security

- **Phase 1 (first-party only):** refactor existing feature areas (DJ tools, edit tools, crates) into plugins inside the repo. No third-party code is loaded. This proves the API.
- **Phase 2 (local plugins, trusted):** load plugins from the companion folder after the DJ enables them, with a clear "this runs with the same access as the app" warning.
- **Phase 3 (isolated):** run each plugin in a `worker_thread` that only receives the facade over `postMessage`, with Node's permission model (`--permission`, `--allow-fs-read` limited to the plugin folder) where the host runtime allows it. Only then consider a plugin directory.

### Versioning

`apiVersion` is an integer. Additive changes keep the number; removals or signature changes bump it, and the apps support the current and previous `apiVersion` for at least one minor release.

## Rollout plan

1. Create `packages/plugin-api` with types, `definePlugin`, `z` re-export and a test harness (`createTestContext(sampleLibrary)`).
2. Move `smart_crates` crate definitions and `build_set` set shapes behind the `crates` / `setShapes` registries (no behaviour change).
3. Add a `plugins/examples/hello-crate` example and a docs page, "Write your first plugin".
4. Phase 2 loading with `plugins.json` and settings UI in both apps.
5. Phase 3 isolation.

## Alternatives considered

- **Separate MCP servers per community feature.** Already possible today and needs no API, but each would decrypt and index the library itself (slow, memory-hungry) and couldn't add Stream Deck keys or reuse the DJ brain.
- **Scripting in SQL only.** Too limited for set planning and key faces.
- **Python plugins.** Would bring back the Python dependency this project removed for non-technical DJs.

## Open questions

- Should plugins be able to add panel views (custom UI in the chat panel), or only data for the existing views?
- How should plugin settings be shown in the Claude extension, which only supports a fixed settings schema in its manifest?
- Do we need per-tool permission prompts in addition to per-plugin ones?

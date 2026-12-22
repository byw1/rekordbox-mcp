# Plugins

Plugins add Claude tools, smart crates, set shapes, exports and Stream Deck keys to Rekordbox Companion. Anyone can write one: it's a folder with two files, and you don't need a build step.

- [Use a plugin](#use-a-plugin)
- [Write your first plugin](#write-your-first-plugin)
- [What a plugin can add](#what-a-plugin-can-add)
- [What a plugin can use](#what-a-plugin-can-use)
- [Share it](#share-it)

> **Beta.** The plugin API is new. It works in the automated tests for both apps; tell us in an [issue](https://github.com/byw1/rekordbox-mcp/issues/new/choose) how it goes for you.

## Use a plugin

1. Ask Claude *"show my plugins"*. It tells you where your **plugins folder** is.
2. Copy the plugin's folder in there.
3. Ask Claude *"turn on wedding-tools"* (with your plugin's name). It tells you what the plugin may do and asks you to confirm.
4. Restart Claude. The Stream Deck picks the plugin up by itself: drag a **Plugin Key** onto your deck and choose which one in its settings.

**Only turn on plugins from people you trust.** A plugin is a small program that runs with the same access to your computer as Rekordbox Companion. The permissions tell you what it asks the app for; they are not a cage around its code.

What the app does to keep you safe:

- Nothing in the plugins folder runs until you turn it on.
- If any of a plugin's files change after that, it is off again until you say yes.
- Plugins get a copy of your library. Through the app they can only *suggest* changes: you see the usual preview, and nothing is written until you agree.
- A plugin that crashes while loading is skipped, and `plugins` tells you why. To start with every plugin off, set `RBC_NO_PLUGINS=1`.
- In read-only mode no new plugin can be turned on, and changes a plugin suggests are refused. Plugins that were already on keep running, and the app can't stop a plugin's own code from touching files, so turn those off too if you want to be certain.

## Write your first plugin

You need this repository set up ([two minutes](../../CONTRIBUTING.md#set-up-in-two-minutes)), but not Rekordbox or a Stream Deck.

```bash
npm run plugin -- new ../my-first-plugin
npm run plugin -- check ../my-first-plugin
```

`new` makes a folder with two files. `package.json` says what the plugin is and what it may do:

```json
{
  "name": "my-first-plugin",
  "version": "0.1.0",
  "description": "What your plugin does, in one sentence.",
  "type": "module",
  "rekordboxCompanion": {
    "apiVersion": 1,
    "name": "My first plugin",
    "entry": "index.mjs",
    "permissions": ["library:read"]
  }
}
```

The folder must have the same name as the plugin. `index.mjs` says what it adds:

```js
/** @type {import('@rekordbox-companion/plugin-api').PluginDefinition} */
export default {
  crates: [
    {
      id: 'long-players',
      name: 'Long players',
      description: 'Tracks over 7 minutes, for long blends and bathroom breaks.',
      build: (library) => library.tracks.filter((t) => t.durationSec > 7 * 60),
    },
  ],
};
```

`check` loads it and tries it on a made-up library:

```
✓ package.json and files
✓ crate "Long players": 124 of 501 sample tracks
```

Then copy the folder into your plugins folder, turn it on, and ask Claude for *"my crates"*. After each edit, turn it on again, because its files changed.

To give Claude tools with inputs, export a function instead. It receives [`z`](https://zod.dev) to describe them, so you still have nothing to install:

```js
export default ({ z }) => ({
  tools: [
    {
      name: 'songs_from',
      title: 'Songs from a year',
      description: 'Lists tracks released in a given year.',
      input: z.object({ year: z.number().int() }),
      run: ({ year }, { library, showTracks }) => showTracks(`From ${year}`, library.tracks.filter((t) => t.year === year)),
    },
  ],
});
```

[`examples/plugins/wedding-tools`](https://github.com/byw1/rekordbox-mcp/tree/main/examples/plugins/wedding-tools) uses every feature once. Copy the parts you need.

Want to split your code into files or use a package? Bundle it into one file first (`npx esbuild src/index.js --bundle --platform=node --format=esm --outfile=index.mjs`). Folders containing `node_modules` are refused.

## What a plugin can add

| In your plugin | What the DJ gets | Needs |
|---|---|---|
| `tools` | A Claude tool called `<plugin>__<name>` | |
| `prompts` | A ready-made prompt in Claude's menu | |
| `crates` | A crate in *"show my crates"* | `library:read` |
| `setShapes` | An energy curve for *"build me a set"* | |
| `exporters` | A Claude tool that saves a playlist or set to `Music/Rekordbox Companion` in your format | `library:read`, `files:export` |
| `streamDeck.keys` | A choice in the **Plugin Key** settings, with tap and hold | |

A tool can return text, any JSON value, or `showTracks(title, tracks)` to show a list in the chat panel.

A Stream Deck key returns what to draw from `face()`: `label`, `big`, `title`, `sub`, `badge`, `camelot`, `progress` (0–1), `accent` (hex colour) and `muted`. It is redrawn twice a second, so keep it quick.

## What a plugin can use

Every function gets a context (crates get just the library):

| | |
|---|---|
| `library` | `tracks`, `track(id)`, `find(text)`, `search(query)`, `playlists()`, `playlistTracks(name)`, `sessions()`, `sessionTracks(id)`, `lastPlayed()`, `cues(id)`, `energy(track)`, `suggestNext(track)` |
| `state` | `get(key)` and `set(key, value)`: up to 1 MB of JSON, shared by Claude and the Stream Deck |
| `log` | `info(text)` and `warn(text)` |
| `proposeEdit(changes)` | Tools only, with `library:propose-edit`. The same changes as [`edit_library`](../reference/tools.md), shown to the DJ as a preview. Missing when library writing is off, so check for it |
| `nowPlaying`, `activeSet` | Stream Deck keys only |

The full types, with comments, are in [`packages/plugin-api/src/types.ts`](https://github.com/byw1/rekordbox-mcp/blob/main/packages/plugin-api/src/types.ts).

`apiVersion` is 1. New features keep that number. If something ever has to change or go, the number goes up.

## Share it

Put your plugin in its own GitHub repository with a README that shows what it does, then add it to the list below in a pull request.

### Community plugins

| Plugin | What it adds | By |
|---|---|---|
| [hello-crate](https://github.com/byw1/rekordbox-mcp/tree/main/examples/plugins/hello-crate) | The smallest example: one crate | Rekordbox Companion |
| [wedding-tools](https://github.com/byw1/rekordbox-mcp/tree/main/examples/plugins/wedding-tools) | First-dance crate, wedding set shape, clean-version finder, running order export, request counter key | Rekordbox Companion |

A place in this list is not a security review. Read the code before you turn a plugin on.

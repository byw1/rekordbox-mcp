# Architecture tour

A 10-minute read for new contributors. It follows one question, *"what mixes well after Glue?"*, from Claude down to the bytes on disk, then looks at writes, the Stream Deck and testing.

```
             Claude desktop                         Stream Deck app
                   │ stdio (MCP)                           │ WebSocket
     ┌─────────────▼──────────────┐         ┌──────────────▼──────────────┐
     │ packages/mcp               │         │ packages/streamdeck         │
     │  server.ts   read tools    │         │  plugin.ts   entry          │
     │  dj-tools.ts set planning  │         │  companion.ts shared state  │
     │  edit-tools.ts writes      │         │  actions.ts  keys & dials   │
     │  ui/panel.ts in-chat panel │         │  render.ts   SVG key faces  │
     └─────────────┬──────────────┘         └──────────────┬──────────────┘
                   └───────────────┬───────────────────────┘
                     ┌─────────────▼──────────────┐
                     │ packages/core              │
                     │  locate → sqlcipher →      │
                     │  sqlite → library → dj     │
                     │  editor / edits / rbxml    │
                     │  shared (saved sets)       │
                     └─────────────┬──────────────┘
                         master.db (+ -wal), ANLZ files,
                         companion folder (sets, backups)
```

## 1. Finding the library: `core/src/locate.ts`, `problems.ts`, `diagnose.ts`

`locateLibrary()` looks in the standard Rekordbox folders (`~/Library/Pioneer/rekordbox`, `%APPDATA%\Pioneer\rekordbox`), honours an override path from settings (`RBC_LIBRARY_PATH` in the Claude extension), and reads Rekordbox's own `options.json` (`db-path`) to follow libraries moved elsewhere, such as an external drive. When nothing is found, `problems.ts` turns the situation into a `FriendlyProblem` (title + fix in plain words) and `diagnose.ts` builds the setup checklist that `check_setup` and the Stream Deck settings panel show.

## 2. Unlocking it: `core/src/sqlcipher.ts`

Rekordbox 6 and 7 store `master.db` with SQLCipher 4 (AES-256-CBC, 4096-byte pages, 80 reserved bytes per page, PBKDF2-SHA512 with 256,000 iterations, HMAC-SHA512 per page). The passphrase is the same for every user and has been public for years via pyrekordbox. We decrypt it **in plain JavaScript with `node:crypto`**, so there's no native addon to compile for each OS and Node version.

If Rekordbox is running, recent changes live in `master.db-wal`. `decryptDatabase()` applies committed WAL frames on top of the main file, skipping uncommitted ones, and returns a plain SQLite image. Neither file is ever opened for writing.

## 3. Querying it: `core/src/sqlite.ts`

`MemoryDatabase` loads that image into the official SQLite WebAssembly build with `sqlite3_deserialize`. Read-only connections set `PRAGMA query_only`. `readOnlyQuery()` backs the `query_library` tool: it refuses anything `sqlite3_stmt_readonly` says can write, caps rows and stops long queries with a progress handler.

## 4. Indexing it: `core/src/library.ts`

`RekordboxLibrary` reads `djmdContent` and friends once into plain `Track` objects (artist, genre, key, Camelot code, BPM, rating, My Tags, file path...) and keeps them in memory. Search is a linear scan over pre-normalised text: 1–2 ms for 30,000 tracks, simpler and faster than an index. It also builds the playlist tree, evaluates smart playlists (`smartlist.ts`), reads play history and cues, and parses analysis files on demand (`anlz.ts`: beat grid and phrases).

`refresh()` re-checks file timestamps and reloads only when Rekordbox has saved, so both apps stay current a few seconds after a change.

Columns are discovered at runtime (`cols()`), never assumed, because Rekordbox adds and removes columns between versions.

## 5. Thinking about it: `core/src/dj.ts`

`DjBrain` is built once per track list and cached:

- **Energy 1–10**: the DJ's own tags win (a My Tag like "Peak time", or "Energy 7" in the comment as Mixed In Key writes it); otherwise it's estimated from genre and BPM.
- **Transition score**: harmonic move on the Camelot wheel (`keys.ts`), tempo distance (half/double-time aware), energy direction, and a bonus for transitions the DJ has actually played in their history.
- **planSet**: beam search along an energy curve (warm-up, peak, journey, closing...).
- **planTransition**: phrase-aware mix points from the analysis files.
- **gigInsights, smartCrates, findDuplicates, cleanupSuggestions**.

So *"what mixes well after Glue?"* is `suggest_next_tracks` → `library.suggestNext()` / `DjBrain` scoring → a ranked list.

## 6. Talking to Claude: `packages/mcp`

`server.ts` creates an MCP server with read tools, `dj-tools.ts` and `edit-tools.ts` register the rest. Each tool returns **two things**: compact JSON text for the model, and `structuredContent` for the **in-chat panel** (`ui/panel.ts`, an MCP App rendered by Claude). Tools are annotated `readOnlyHint` where true. Prompts (`plan-gig`, `next-track`...) package common workflows.

`build.mjs` bundles the server into one ESM file plus the SQLite `.wasm`, inlines the panel into one HTML file, and packs `out/Rekordbox-Companion.mcpb`. The full list of tools is in the [generated reference](../reference/tools.md).

## 7. The Stream Deck: `packages/streamdeck`

The plugin embeds the same core. `companion.ts` owns shared state (library handle, active set, mix mode, session timer) and polls for library changes; `actions.ts` defines each key and dial; `render.ts` draws key faces as SVG, coloured by Camelot key. Sets saved in Claude reach the deck through `core/src/shared.ts`, which stores small JSON files in the **companion folder** (never inside Rekordbox's data).

## Safe writes

Writes are deliberately separate from reads (`edits.ts`, `editor.ts`):

1. **Preview**: `edit_library` runs the operations on an in-memory copy and returns a human-readable diff plus a plan id and the library's hash. Nothing is written.
2. **Confirm**: the user agrees (panel button or Claude's confirmation).
3. **Guard**: `apply_library_edit` refuses if Rekordbox is running (`process.ts`) or the file hash changed since the preview.
4. **Backup**: copies the current library into `companion/backups/` and verifies it decrypts.
5. **Write**: re-encrypts the edited image with the original salt (`encryptDatabase`), checks it reads back, bumps Rekordbox's USN counters, keeps `masterPlaylists6.xml` in step, and swaps it in atomically, removing stale `-wal`/`-shm`.
6. **Undo**: restores the backup. The last 30 are kept.

Cue edits (`edit_cues`) also rewrite the track's ANLZ analysis files (`anlzcues.ts`), which are backed up, verified and restored by undo along with the library.

**Read-only mode** (`readonly.ts`): with the extension setting on, or `RBC_READ_ONLY=1`, `LibraryEditor` and `runUsbExport` refuse every write themselves, whatever calls them, and the extension hides the tools that need them (`mcp/src/safety.ts`). New code that changes a library or a stick must go through one of those two, or check `readOnlyFromEnv()`.

**Beta labels**: features that pass our tests but too few people have confirmed on real gear are listed in `BETA_TOOLS` (`mcp/src/safety.ts`) with their evidence in `docs/data/field-tests.json`.

## Testing

- `packages/core/test/fixtures` holds small libraries **encrypted with real SQLCipher** (generated by `scripts/make_fixtures.py`) and real analysis files, so decryption is tested against the true format.
- `npm run sample-library` generates bigger, realistic libraries (`core/src/sample.ts`) for development and performance work.
- `packages/mcp/test/e2e.test.ts` runs the **built** extension over stdio, like Claude does.
- `packages/streamdeck/test` drives the plugin with a fake Stream Deck.
- CI runs everything on Linux, macOS and Windows.

## Where to start

- Improve a DJ heuristic: `core/src/dj.ts` and `core/test/dj.test.ts`.
- Add a Claude tool: `mcp/src/server.ts` (or `dj-tools.ts`), an e2e case, then `npm run docs:tools`.
- Add a Stream Deck key: `streamdeck/src/actions.ts`, the plugin `manifest.json`, an icon in `imgs/actions/`.
- Support a new Rekordbox version: `core/src/library.ts` column handling and a fixture.

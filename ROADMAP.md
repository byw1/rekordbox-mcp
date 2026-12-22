# Roadmap

Where Rekordbox Companion is going, and what's already done. Every open item links to an issue: 👍 the ones you want most, and comment there if you'd like to build one.

**Status:** ✅ shipped on `main` · 🚧 in progress · 📋 planned (open for contributors) · 🙋 needs the maintainer (account, hardware or a decision)

**Principles that don't change:** reading never writes; every write is previewed, backed up and undoable; nothing leaves the DJ's computer without an explicit opt-in; setup never needs a terminal.

## Already shipped

- ✅ Read-only core: pure-JS SQLCipher + SQLite WebAssembly, Rekordbox 6 and 7, WAL-aware, Mac and Windows
- ✅ Claude extension with an in-chat panel; Stream Deck plugin with 9 keys and 3 Stream Deck + dials
- ✅ Smart playlists, streaming tracks, external-drive libraries, plain-English setup checklist
- ✅ Energy-curve set planner, phrase-aware transition plans, gig insights, smart crates, library health
- ✅ Safe editing of playlists, ratings, colours, comments and My Tags, with preview, backup and undo; Rekordbox XML export/import

## 1. Open source and docs

| # | Idea | Status |
|---|---|---|
| 1 | Contributor guide, code of conduct, security policy, issue and PR templates | ✅ [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md) |
| 2 | Public roadmap plus a GitHub Projects board | ✅ this file · 🙋 board: [#9](https://github.com/byw1/rekordbox-mcp/issues/9) |
| 3 | Docs site: architecture tour, tool reference, recipes | ✅ [docs/guide](docs/guide/README.md), [generated tool reference](docs/reference/tools.md) |
| 4 | "Good first issue" labels and starter issues | ✅ [good first issues](https://github.com/byw1/rekordbox-mcp/labels/good%20first%20issue) |
| 5 | Dev container / Codespaces, one click to start coding | ✅ [.devcontainer](.devcontainer/devcontainer.json) |
| 6 | Sample-library generator, so nobody needs a real Rekordbox library | ✅ `npm run sample-library` |
| 7 | Changelog and semantic-versioning releases | ✅ [CHANGELOG.md](CHANGELOG.md), [RELEASING.md](RELEASING.md) |
| 8 | Plugin API for community tools and Stream Deck keys | ✅ beta: [plugin guide](docs/guide/plugins.md), [RFC 0001](docs/rfcs/0001-plugin-api.md) · [#10](https://github.com/byw1/rekordbox-mcp/issues/10) |

## 2. Quality and trust

| # | Idea | Status |
|---|---|---|
| 9 | Golden tests against several Rekordbox versions (6.x to 7.3) | ✅ [#11](https://github.com/byw1/rekordbox-mcp/issues/11) |
| 10 | Fuzz tests on the database and analysis-file parsers | ✅ [#12](https://github.com/byw1/rekordbox-mcp/issues/12) |
| 11 | Performance benchmarks in CI that fail if anything gets slower | ✅ [#13](https://github.com/byw1/rekordbox-mcp/issues/13) |
| 12 | Crash-safe write journal and a "repair my library" tool | ✅ [#14](https://github.com/byw1/rekordbox-mcp/issues/14) |
| 13 | Optional telemetry: off by default, fully transparent | ✅ [#15](https://github.com/byw1/rekordbox-mcp/issues/15) |
| 14 | One-click "send diagnostics" bug-report bundle | ✅ [#16](https://github.com/byw1/rekordbox-mcp/issues/16) |

## 3. DJ superpowers

| # | Idea | Status |
|---|---|---|
| 15 | Waveform previews with audio snippets in the chat panel | ✅ [#17](https://github.com/byw1/rekordbox-mcp/issues/17) |
| 16 | Gig prep mode: printable set sheet and cue checklist | ✅ [#18](https://github.com/byw1/rekordbox-mcp/issues/18) |
| 17 | Venue profiles (club, wedding, bar) that shape set energy | ✅ [#19](https://github.com/byw1/rekordbox-mcp/issues/19) |
| 18 | Request handling: "someone asked for X, get me there in 3 tracks" | ✅ [#20](https://github.com/byw1/rekordbox-mcp/issues/20) |
| 19 | Transition path finder between any two tracks | ✅ [#21](https://github.com/byw1/rekordbox-mcp/issues/21) |
| 20 | Genre and mood auto-tagging from your existing tags | ✅ [#22](https://github.com/byw1/rekordbox-mcp/issues/22) |
| 21 | Smart duplicate merge that keeps cues and play history | ✅ [#23](https://github.com/byw1/rekordbox-mcp/issues/23) |
| 22 | Crate digger for forgotten tracks in your own library | ✅ [#24](https://github.com/byw1/rekordbox-mcp/issues/24) |
| 23 | "Teach me" mode that explains why two tracks mix well | ✅ [#25](https://github.com/byw1/rekordbox-mcp/issues/25) |
| 24 | Post-gig recap with stats, highlights and a shareable card | ✅ [#26](https://github.com/byw1/rekordbox-mcp/issues/26) |
| 25 | USB export checker: missing files and analysis before a gig | ✅ [#27](https://github.com/byw1/rekordbox-mcp/issues/27) |
| 26 | Multi-library support (laptop plus USB sticks) | ✅ [#28](https://github.com/byw1/rekordbox-mcp/issues/28) |

## 4. Stream Deck and hardware

| # | Idea | Status |
|---|---|---|
| 27 | Bundled ready-made profile for one-click layouts | 🙋 export from the Stream Deck app ([guide](docs/streamdeck.md#ready-made-profiles)): [#29](https://github.com/byw1/rekordbox-mcp/issues/29) |
| 28 | Live "now playing" from Rekordbox's history updates | ✅ [#30](https://github.com/byw1/rekordbox-mcp/issues/30) |
| 29 | Ask-Claude keys that run your favourite prompt | ✅ [#31](https://github.com/byw1/rekordbox-mcp/issues/31) |
| 30 | Visual set timeline on Stream Deck + touch strips | ✅ [#32](https://github.com/byw1/rekordbox-mcp/issues/32) |
| 31 | Light and haptic cues when the next transition is due | ✅ [#33](https://github.com/byw1/rekordbox-mcp/issues/33) |
| 32 | MIDI bridge as groundwork for controller integrations | 📋 groundwork shipped, needs a real MIDI output: [#34](https://github.com/byw1/rekordbox-mcp/issues/34) |

## 5. Reach and polish

| # | Idea | Status |
|---|---|---|
| 33 | Windows installer and tested Windows flows | ✅ [#35](https://github.com/byw1/rekordbox-mcp/issues/35) |
| 34 | Localisation (Spanish, Japanese, German, Portuguese) | ✅ [#36](https://github.com/byw1/rekordbox-mcp/issues/36) |
| 35 | Remote mode so phone or web Claude can see a library summary | 🙋 design in [remote-mode.md](docs/remote-mode.md), needs decisions: [#37](https://github.com/byw1/rekordbox-mcp/issues/37) |
| 36 | Accessibility pass on panels and key art | ✅ [#38](https://github.com/byw1/rekordbox-mcp/issues/38) |
| 37 | Landing page demo video and GIFs | ✅ [#39](https://github.com/byw1/rekordbox-mcp/issues/39) |
| 38 | Claude extension directory and Elgato Marketplace submissions | 🙋 [#40](https://github.com/byw1/rekordbox-mcp/issues/40) |
| 39 | Auto-update check in both apps | ✅ [#41](https://github.com/byw1/rekordbox-mcp/issues/41) |
| 40 | GitHub Discussions / Discord community | 🙋 [#42](https://github.com/byw1/rekordbox-mcp/issues/42) |

## Longer term

- Hot cue and memory cue editing (needs the ANLZ analysis files updated in step) — ✅ `edit_cues`, writes the library and the .DAT/.EXT files together [#43](https://github.com/byw1/rekordbox-mcp/issues/43)
- Genre, artist and BPM editing in `edit_library` — 🚧 genre and bulk retag done (`setGenre`, `renameGenre`, `retag_tracks`); artist and BPM still to do [#44](https://github.com/byw1/rekordbox-mcp/issues/44)
- Code-signed installers — ✅ pipeline, checksums and build provenance ([signing.md](docs/signing.md)); 🙋 needs a code-signing certificate and an Elgato Marketplace submission: [#45](https://github.com/byw1/rekordbox-mcp/issues/45)

## How this file is kept up to date

Each row links to an issue labelled [`roadmap`](https://github.com/byw1/rekordbox-mcp/labels/roadmap). When a PR closes one, change its status here in the same PR.

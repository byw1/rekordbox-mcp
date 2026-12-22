# Changelog

All notable changes for DJs and contributors. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/): until 1.0, minor versions may change tool arguments; patch versions never do.

Add a line under **Unreleased** in every user-facing PR. `npm run version:bump` moves it under the new version when we release (see [RELEASING.md](RELEASING.md)).

## [Unreleased]

### Added
- Works with any AI app: a `rekordbox-companion` command that starts the MCP server for Claude Code, Cursor, VS Code, ChatGPT and Codex, Gemini and others, with `setup <app>` to print the settings and a guide saying which apps were tested. Codex and Claude Code now get the short text reply instead of the panel's data.
- Command line without AI: `search`, `next`, `mix`, `set`, `track`, `playlists`, `history`, `health` and more, as text or `--json`.
- Small tool set for local models (`--tools small`): ten simple, read-only tools that take about a tenth of the context, and forgive common mistakes in arguments.
- Linux: finds copied libraries, mounted Windows and Mac drives and Wine, and opens a CDJ USB stick as a read-only library. Writes are blocked while Rekordbox runs under Wine.
- Tracks can be named "Glue by Bicep" anywhere a track is asked for.
- Convert, repair and enrich: `import_dj_library` brings playlists, cues, loops and ratings from Serato, Traktor and Engine DJ, and `export_dj_library` takes Rekordbox playlists to them; `rescue_missing_files` finds moved or renamed files and relinks them, keeping playlists, cues and grids; `suggest_cues` proposes cues at the intro, breakdown, drop and outro from Rekordbox's phrase analysis; `look_up_tags` fills missing years, labels and genres from MusicBrainz, off until you allow it because it sends artist and title to musicbrainz.org. `edit_library` can now set years and labels. Every library change is previewed, backed up and undoable. See the [guide](docs/guide/convert-and-repair.md).
- Read-only mode: one switch in the extension settings (or `RBC_READ_ONLY=1`) turns off every change to your Rekordbox library and USB sticks. The core refuses the writes itself, and the editing tools disappear from Claude.
- Share a library check: ask Claude to "check my library and share the result". It tests a temporary copy, shows an anonymous report and opens a filled-in GitHub form, so the compatibility list can grow with one click.
- A real-gear checklist with open results (docs/hardware-tests.md), and an honest comparison with other Rekordbox tools (docs/comparison.md).
- Security: CodeQL, dependency audits and the OpenSSF Scorecard run on the repository for free.
- Beta labels: library editing, cue editing and USB export now say "beta" until several people confirm them in the real Rekordbox app and on real players.

## [0.4.0] - 2026-12-22

### Added
- Install it your way: an npm package (`rekordbox-companion`), a Homebrew formula, a Windows package for winget, a Claude Code plugin and an MCP Registry entry, all built and published by the release workflow after every test passes ([docs/publishing.md](docs/publishing.md)).
- A shorter README with one animation, and corrected safety wording on the website: editing is in beta, and every change is previewed, backed up and undoable.
- Plugins (beta): add your own Claude tools, prompts, smart crates, set shapes, exports and Stream Deck keys from a folder with two files. Plugins are off until you turn them on (`plugins`, `set_plugin`), are switched off again if their files change, and can only suggest library changes. `npm run plugin -- new` and `check` help you write one; guide in docs/guide/plugins.md ([#10](https://github.com/byw1/rekordbox-mcp/issues/10)).
- Community: recipe gallery with a share form, CONTRIBUTORS.md, SUPPORT.md and quick replies for maintainers.
- Streaming imports, USB export and set history: `import_playlist` reads public Spotify, Beatport and SoundCloud playlists (or pasted lists and CSVs), matches them to the library and lists what's missing with store links; `export_to_usb` writes CDJ-ready sticks (audio, analysis and a new export.pdb writer), planned first and never overwriting a Rekordbox-made stick without a backup; `set_history` shows how sets evolved month by month. The USB reader now reads row counts the way Rekordbox packs them, fixing pages with more than 255 rows.
- Library writes: genre changes and bulk retagging (`retag_tracks`, genre spelling fixes), playlist folder paths ("Gigs/2026/December") and A–Z folder sorting, drag-to-reorder playlists in the panel, and cue editing (`edit_cues`: hot cues A–H, memory cues and loops by bar, beat or phrase) written to both the library and the track's analysis files, backed up, verified and undoable ([#78](https://github.com/byw1/rekordbox-mcp/pull/78)).
- Faster library engine: opening an unchanged library takes about a tenth of a second (startup cache); refreshes while Rekordbox runs read only its new changes and keep unchanged tracks; loading runs in a background thread so Claude and the Stream Deck never freeze; search forgives typos ("bicpe" finds Bicep) and says what it corrected; next-track picks, history, cues and XML export are much faster; tool replies are smaller so long chats stay fast.
- Trust: a compatibility page by Rekordbox version, computer and app, rebuilt from test results; a benchmark page against other Rekordbox MCP servers with a reproducible harness (`scripts/bench-vs.mjs`); `scripts/verify-library.mjs` checks a copy of a real library (reader, every Claude tool, and a write-and-undo round trip) and writes a report with no track names or paths, and Rekordbox 7.3 is now verified on a real library (29/29 checks); release installers now come with SHA-256 checksums and GitHub build provenance, and the Claude extension is signed automatically once a code-signing certificate is added (docs/signing.md).
- Power tools: `find_tracks` plain-English search ("dark techno 124-128, 8A, never played out"), `similar_tracks` sound-alike search from Rekordbox's own waveform analysis, `check_analysis` for misanalysed BPMs, keys and drifting grids, `stems_and_loops` (saved loops, acapellas and instrumentals, stem-friendly sections, mashup ideas), live `now_playing` with next-track picks, MCP resources (now playing, playlists, sets, last gig, tracks) and six guided prompts including "Prep my gig" ([#73](https://github.com/byw1/rekordbox-mcp/pull/73)).
- Installer end-to-end tests: CI unpacks the real `.mcpb` and `.streamDeckPlugin` on macOS, Windows and Linux, starts them the way Claude Desktop and the Stream Deck app do (default settings, library auto-detected, server on Node 18 and 22, plugin on Node 24), calls every Claude tool, places every Stream Deck action on a key or dial, presses and turns them, and loads the settings page in a real browser. It found `gig_prep` and `usb_library` missing from the extension's tool list in Claude Desktop, now fixed.
- Ease of use: first-run welcome tour in the panel (`welcome`, "Show me around" prompt); plain-English errors with one-click fixes ("I closed Rekordbox, apply now", "It's plugged in, check again", "Try again"); switch between libraries on this computer, external drives and USB sticks (`switch_library`, shared with the Stream Deck); undo timeline with one-tap rollback (`edit_history`); dark, high-contrast booth theme with big touch targets; short voice-friendly replies while mixing (`companion_settings`, "I'm about to play" prompt); Stream Deck profile generator from `profiles/layouts.json` (not bundled until checked on a real device).
- Stream Deck: Track Clock key and "On Air" countdown on Last Played, with amber and flashing red mix cues; Ask Claude key with prompt presets; Set Timeline dial for Stream Deck +; instant updates when Rekordbox writes its history; MIDI bridge groundwork; layout and profile guide in docs/streamdeck.md ([#8](https://github.com/byw1/rekordbox-mcp/pull/8)).
- Quality and reliability: golden tests on four Rekordbox library layouts (6.x to 7.3 shapes); fuzzing of every parser (fixed 10 crash and robustness bugs it found); 20k-track performance benchmarks gated in CI (text search about 8x faster); crash-safe write journal with automatic recovery and a `repair_library` tool; redacted diagnostics reports for bug reports; opt-in anonymous usage statistics, off by default and kept on the computer until a statistics server exists ([#60](https://github.com/byw1/rekordbox-mcp/pull/60)).
- DJ superpowers: routes to a requested track and a transition path finder, teach-me explanations for mixes, venue profiles for set planning, gig prep with a printable set sheet, USB stick reader and export checker (laptop vs USB), Deep cuts crate digger, My Tag suggestions, duplicate merge that keeps cues and history, post-gig recap with a shareable card, and waveform previews with audio clips in the panel ([#7](https://github.com/byw1/rekordbox-mcp/pull/7)).
- Reach and polish: Claude panel in Spanish, German, Japanese and Portuguese; Stream Deck keys, dials, settings and action names in Spanish, German and Japanese; accessibility pass (keyboard, screen readers, contrast); optional daily update check in both apps; Windows guide; scripted demo GIFs and videos; store submission packet; remote-mode design; community setup guide ([#63](https://github.com/byw1/rekordbox-mcp/pull/63)).
- Smart DJ features: `build_set` plans sets along an energy curve with harmonic, in-tempo transitions; `plan_transitions` gives phrase-aware mix points; `gig_insights`, `smart_crates` and `library_health`; five ready-made prompts ([#6](https://github.com/byw1/rekordbox-mcp/pull/6)).
- Safe library editing: previewed, backed-up and undoable changes to playlists, ratings, colours, comments and My Tags, plus Rekordbox XML export and import ([#5](https://github.com/byw1/rekordbox-mcp/pull/5)).
- Stream Deck: five new keys (Step Back, Mix Pick, Key Wheel, Set Timer, Session Stats, Set Picker), three Stream Deck + dials, auto-follow and a new settings panel ([#4](https://github.com/byw1/rekordbox-mcp/pull/4)).
- `check_setup` checklist with plain-language fixes, a download page and store listing kit ([#3](https://github.com/byw1/rekordbox-mcp/pull/3)).
- Smart playlist contents, Windows and `file://` paths, streaming tracks and Rekordbox 7.x columns ([#2](https://github.com/byw1/rekordbox-mcp/pull/2)).
- Contributor docs, roadmap, docs site, dev container, sample library generator (`npm run sample-library`), generated tool reference and release tooling.

### Fixed
- Panel: set list arrow buttons no longer overlap the transition line.

## [0.1.0] - 2026-12-16

### Added
- First version: read-only core that decrypts Rekordbox 6/7 libraries in memory (pure JS SQLCipher + SQLite WebAssembly), the Claude desktop extension with an in-chat panel, and the Stream Deck plugin ([#1](https://github.com/byw1/rekordbox-mcp/pull/1)).

[Unreleased]: https://github.com/byw1/rekordbox-mcp/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/byw1/rekordbox-mcp/releases/tag/v0.4.0
[0.1.0]: https://github.com/byw1/rekordbox-mcp/pull/1

# Contributing to Rekordbox Companion

Thanks for helping! This project gives DJs a fast, safe way to talk to their Rekordbox library in Claude and to see what's next on a Stream Deck. Contributions of every size are welcome: a typo fix, a new Stream Deck key, a smarter set planner, a translation, or a bug report from your own gig.

**You don't need Rekordbox, a Stream Deck or your own music library to contribute.** Everything can be developed and tested against a generated sample library.

- [Ways to help](#ways-to-help)
- [Set up in two minutes](#set-up-in-two-minutes)
- [Project layout](#project-layout)
- [Making a change](#making-a-change)
- [Pull requests](#pull-requests)
- [Ground rules for library safety](#ground-rules-for-library-safety)
- [Getting help](#getting-help)

## Ways to help

- **Try it and report what happens.** Especially on Windows, with Rekordbox 6.x, with huge libraries, or with libraries on external drives. Use the [bug report form](https://github.com/byw1/rekordbox-mcp/issues/new?template=bug_report.yml).
- **Pick a starter issue.** Issues labelled [`good first issue`](https://github.com/byw1/rekordbox-mcp/labels/good%20first%20issue) are small, well-described and come with pointers to the right files.
- **Pick something from the [roadmap](ROADMAP.md).** Comment on the linked issue first so nobody duplicates work.
- **Improve the docs.** If something confused you, it will confuse the next person too.
- **Write a plugin.** Add your own Claude tools, crates, set shapes, exports or Stream Deck keys without touching the core: [plugin guide](docs/guide/plugins.md).
- **Share a recipe.** A prompt that works for you belongs in the [gallery](docs/guide/gallery.md). There's a [form](https://github.com/byw1/rekordbox-mcp/issues/new?template=recipe.yml); no Git needed.
- **Share DJ knowledge.** Ideas for better transition scoring, energy estimation or set shapes are as valuable as code. Open a [feature request](https://github.com/byw1/rekordbox-mcp/issues/new?template=feature_request.yml) or start a Discussion.

## Set up in two minutes

You need **Node.js 20 or newer** (22 is what CI uses) and git. Python is only needed to regenerate the encrypted test fixtures, which you almost never need to do.

```bash
git clone https://github.com/byw1/rekordbox-mcp.git
cd rekordbox-mcp
npm install
npm run build            # core + out/Rekordbox-Companion.mcpb + out/*.streamDeckPlugin
npm test                 # unit + end-to-end tests
npm run e2e:installers   # install the packed .mcpb and .streamDeckPlugin like the real apps and drive them
npm run sample-library   # writes ./sample-library/master.db (1,500 made-up tracks)
```

Or open the repo in a **GitHub Codespace / VS Code Dev Container**: everything above runs automatically ([.devcontainer](.devcontainer/devcontainer.json)).

### Try your change against the sample library

```bash
# Claude extension over stdio, using the sample library (handy with the MCP Inspector)
RBC_LIBRARY_PATH=$PWD/sample-library npx @modelcontextprotocol/inspector node packages/mcp/dist/bundle/server/index.mjs

# Or in code
node -e "import('./packages/core/dist/index.js').then(async c => { const l = await c.RekordboxLibrary.openFile('sample-library/master.db'); console.log(l.stats()) })"
```

`npm run sample-library -- --tracks 30000` makes a stress-size library; `--seed` changes the music, `--gigs` the amount of play history. The library is encrypted exactly like a real Rekordbox 6/7 library, so the full read and write paths are exercised.

To install your build in the real apps, double-click `out/Rekordbox-Companion.mcpb` (Claude desktop) or `out/com.byw1.rekordbox-companion.streamDeckPlugin` (Stream Deck). In Claude, set the extension's *Library location* to your `sample-library` folder if you don't want to use your own library.

## Project layout

```
packages/core        Library reader and DJ brain (no UI, no MCP). Everything else builds on this.
  src/sqlcipher.ts   SQLCipher 4 decrypt/encrypt in plain JS (node:crypto)
  src/sqlite.ts      SQLite in WebAssembly, in-memory
  src/library.ts     RekordboxLibrary: tracks, playlists, history, cues, search
  src/anlz.ts        Analysis files (beat grid, phrases)
  src/dj.ts          Energy, transition scoring, set planning, insights, crates
  src/edits.ts       Library edit operations
  src/editor.ts      Preview → backup → write → verify → undo
  src/rbxml.ts       Rekordbox XML export/import
  src/sample.ts      Sample library generator
packages/plugin-api  Community plugins: types, loader, permissions
packages/mcp         Claude desktop extension (.mcpb): tools, prompts, in-chat panel (ui/)
packages/streamdeck  Stream Deck plugin: keys, dials, settings panel
examples/plugins/    Example plugins to copy
docs/                Website, guides and reference (published to GitHub Pages)
web/try              The website's live demo: the real server and panel in a browser tab (npm run check:try)
scripts/             Fixtures, sample library, icons, docs generation, versioning
```

Read [docs/guide/architecture.md](docs/guide/architecture.md) for how the pieces fit together.

## Making a change

1. **Open or find an issue** for anything bigger than a small fix, and say you're taking it.
2. **Branch** from `main`: `git switch -c feat/short-description`.
3. **Write a test.** Core logic gets a unit test in `packages/core/test`. A new Claude tool gets a case in `packages/mcp/test/e2e.test.ts` (it runs the built server over stdio). Stream Deck behaviour is tested with the fake Stream Deck in `packages/streamdeck/test`.
4. **Run the checks** before pushing:
   ```bash
   npm run typecheck && npm run build && npm test
   ```
5. **Update docs.** New or changed Claude tools: run `npm run docs:tools` to regenerate [docs/reference/tools.md](docs/reference/tools.md). User-facing changes: add a line under *Unreleased* in [CHANGELOG.md](CHANGELOG.md).

### Style

- TypeScript, strict mode, ES modules. Keep runtime dependencies minimal: both apps ship as single bundles inside other apps' Node runtimes, so **no native addons**.
- Write user-facing text for a DJ who has never opened a terminal: plain words, say what to do next, no stack traces.
- Never print to **stdout** in the Claude extension: stdout is the MCP channel. Log to stderr.
- Prefer small, pure functions in `core` and thin adapters in `mcp` and `streamdeck`.

### Commit messages and PR titles

We use [Conventional Commits](https://www.conventionalcommits.org/) for PR titles because the squash-merge title becomes the changelog line:

```
feat(streamdeck): add a Loop Roll key
fix(core): read BPM from 7.2 libraries with empty AnalysisDataPath
docs: explain library location on external drives
```

Types: `feat`, `fix`, `perf`, `docs`, `test`, `refactor`, `build`, `ci`, `chore`. Scopes: `core`, `mcp`, `streamdeck`, `docs`, `site`.

## Pull requests

- Keep PRs focused: one feature or fix per PR.
- Fill in the PR template, including **how you tested it**.
- Screenshots or a short GIF for anything visual (panels, keys, website).
- CI runs typecheck, build and tests on Linux, macOS and Windows, then installs the packed installers on each OS and drives every tool, key and dial (`npm run e2e:installers`). It must be green.
- A maintainer will review, usually within a few days. Small follow-up commits are fine; we squash on merge.

## Credit

Everyone who helps goes in [CONTRIBUTORS.md](CONTRIBUTORS.md), whether they wrote code, tested on their decks, translated or reported a bug. Add yourself in your pull request.

## Ground rules for library safety

DJs trust this project with years of cue points and playlists. These rules are not negotiable:

1. **Reading never writes.** Read paths work on an in-memory decrypted copy. Never open the user's `master.db` for writing outside `LibraryEditor`.
2. **Every write goes through `LibraryEditor`**: preview, explicit confirmation, Rekordbox closed, hash unchanged since preview, verified backup, atomic swap, undo.
3. **Never test against a real library in CI** and never commit real library data, audio, or anyone's personal file paths. Use the fixtures or the sample library.
4. **Nothing leaves the user's computer.** No network calls from the core or the apps without an explicit, documented, opt-in setting.

## Getting help

- Questions and ideas: [GitHub Discussions](https://github.com/byw1/rekordbox-mcp/discussions)
- Bugs: [issue forms](https://github.com/byw1/rekordbox-mcp/issues/new/choose)
- Security problems: see [SECURITY.md](SECURITY.md) (please don't open a public issue)

By contributing you agree that your work is released under the project's [MIT licence](LICENSE), and that you'll follow our [Code of Conduct](CODE_OF_CONDUCT.md).

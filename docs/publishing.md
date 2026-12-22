# Where it's published, and how

One version tag publishes everywhere it can. The release jobs at the end of [`ci.yml`](../.github/workflows/ci.yml) run only after every test passes, and [`package-channels.mjs`](../scripts/package-channels.mjs) builds the packages. Everything here is free.

| Channel | People install it with | Updates by itself? |
|---|---|---|
| GitHub release | The download buttons | Yes |
| [MCP Registry](https://registry.modelcontextprotocol.io/) | Apps and directories that read the registry | Yes. GitHub proves who we are, so there is no account or token |
| Homebrew | `brew tap byw1/rekordbox-mcp https://github.com/byw1/rekordbox-mcp`, then `brew install byw1/rekordbox-mcp/rekordbox-companion` | Yes. The formula is in `Formula/`, committed after it installs and passes its test in Homebrew |
| Claude Code | `/plugin install rekordbox-companion --marketplace byw1/rekordbox-mcp` | Yes, from the `claude-plugin` branch |
| npm | `npx -y rekordbox-companion` | After the [one-time setup](#npm-once-about-5-minutes) |
| winget | `winget install byw1.RekordboxCompanion` | No. [One pull request](#winget-each-release-you-want-there) per version |
| Claude's plugin directory | Inside Claude | After the [one-time submission](#claudes-plugin-directory-once-about-10-minutes) |
| Elgato Marketplace | Inside the Stream Deck app | No. [Upload each version](listing/SUBMIT.md#elgato-marketplace) |
| Awesome lists and Glama | Browsing | [Once](#awesome-lists-and-glama-once-about-10-minutes) |

The rest of this page is for the maintainer: the steps that need a personal account.

## npm (once, about 5 minutes)

npm only lets a workflow publish a package that already exists, so the first version goes up by hand.

1. Create a free account at <https://www.npmjs.com/signup> and turn on two-factor authentication.
2. In a terminal on a computer with Node:
   ```bash
   npm login
   npm publish https://github.com/byw1/rekordbox-mcp/releases/latest/download/rekordbox-companion.tgz --access public
   ```
3. Open <https://www.npmjs.com/package/rekordbox-companion/access>. Under **Trusted Publisher** choose **GitHub Actions** and enter owner `byw1`, repository `rekordbox-mcp`, workflow `ci.yml`. Allow `npm publish`. Leave the environment empty.
4. In the [repository variables](https://github.com/byw1/rekordbox-mcp/settings/variables/actions), add `NPM_PUBLISH` with the value `true`.

From then on, each release publishes to npm without a token, and the MCP Registry entry lists the npm package too. npm drops a new trusted publisher that isn't used within 2 days, so do step 3 shortly before a release, or repeat it if a release's npm job fails.

## winget (each release you want there)

The release run's `manifests` download contains `winget/` with three finished files.

1. Open the latest **CI** run for the version tag in [Actions](https://github.com/byw1/rekordbox-mcp/actions/workflows/ci.yml), download **manifests** and unzip it.
2. Open <https://github.com/microsoft/winget-pkgs/new/master>. GitHub offers to fork it: accept.
3. Create each of the three files at `manifests/b/byw1/RekordboxCompanion/<version>/<file name>`, pasting its contents, all on the same branch.
4. Open the pull request. A bot asks you to accept Microsoft's contributor agreement the first time: reply as it says. Checks and a moderator do the rest.

## Claude's plugin directory (once, about 10 minutes)

The directory [no longer takes `.mcpb` files](https://claude.com/docs/connectors/building/submission#choose-where-to-submit-your-connector); a local server is submitted inside a plugin. Ours is on the `claude-plugin` branch. You need a paid Claude plan and GitHub connected on claude.ai.

1. Open <https://claude.ai/directory/manage>, then **Submit new → Plugin bundle**.
2. Repository `byw1/rekordbox-mcp`, plugin path empty, branch `claude-plugin`. Select **Validate**.
3. Expect to be **held for a reviewer**: the server is one bundled file larger than 256 KiB, plus SQLite's WebAssembly file. That is a hold, not a rejection.
4. Data handling: it reads the music library on the user's computer, never uploads it, keeps saved sets and backups on that computer until the user deletes them, and isn't aimed at under-18s. Mention the daily version check on GitHub, playlist pages fetched on request, and the tag lookup, which is off until the user allows it and then sends a track's artist and title to MusicBrainz.
5. Keep **Scheduled check only** or the webhook for updates, then **Submit for review**.

## Awesome lists and Glama (once, about 10 minutes)

1. Sign in at <https://glama.ai/mcp/servers> with GitHub, choose **Add server** and enter `https://github.com/byw1/rekordbox-mcp`. The awesome list below requires a Glama listing linked from our README, so add its badge to `README.md`.
2. Edit <https://github.com/punkpeye/awesome-mcp-servers/edit/main/README.md>. Under **Art & Culture**, in alphabetical order, add this line and open the pull request:
   ```markdown
   - [byw1/rekordbox-mcp](https://github.com/byw1/rekordbox-mcp) [![byw1/rekordbox-mcp MCP server](https://glama.ai/mcp/servers/byw1/rekordbox-mcp/badges/score.svg)](https://glama.ai/mcp/servers/byw1/rekordbox-mcp) 📇 🏠 🍎 🪟 - Talk to your Rekordbox DJ library: plain-English track search, harmonic set planning, gig prep and play history, plus previewed, undoable edits and a Stream Deck plugin.
   ```

## Try the packages locally

```bash
npm run build
npm run package -- npm      # out/rekordbox-companion.tgz
npm run package -- check    # installs it in an empty folder and asks it a question
npm run package -- plugin   # out/claude-plugin, for: claude --plugin-dir out/claude-plugin
```

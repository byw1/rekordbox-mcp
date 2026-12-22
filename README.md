<p align="center"><img src="packages/mcp/assets/icon.png" width="88" alt=""></p>

<h1 align="center">Rekordbox Companion</h1>

<p align="center"><b>Talk to your Rekordbox library in Claude, and keep your next track on your Stream Deck.</b><br>
Free and open source. Works with Rekordbox 6 and 7 on Mac and Windows.</p>

<p align="center">
<a href="https://github.com/byw1/rekordbox-mcp/releases/latest"><img src="https://img.shields.io/github/v/release/byw1/rekordbox-mcp?label=release&color=ff5a36" alt="Latest release"></a>
<a href="https://github.com/byw1/rekordbox-mcp/actions/workflows/ci.yml"><img src="https://github.com/byw1/rekordbox-mcp/actions/workflows/ci.yml/badge.svg?branch=main" alt="Tests"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue" alt="MIT licence"></a>
</p>

<p align="center"><img src="docs/demo/hero.gif" width="860" alt="Asking what mixes after a track, building a warm-up set, and approving playlist changes in a chat, while Stream Deck keys follow the set"></p>

<h3 align="center"><a href="https://github.com/byw1/rekordbox-mcp/releases/latest/download/Rekordbox-Companion.mcpb">⬇ Download for Claude</a> &nbsp;·&nbsp; <a href="https://github.com/byw1/rekordbox-mcp/releases/latest/download/com.byw1.rekordbox-companion.streamDeckPlugin">⬇ Download for Stream Deck</a></h3>

<p align="center">Double-click the file and press <b>Install</b>. It finds your library by itself.<br>
No Rekordbox? <a href="https://byw1.github.io/rekordbox-mcp/try/">Try it in your browser</a> with a made-up library, or turn on <a href="docs/guide/demo.md">demo mode</a> in the app.</p>

## Try asking

> **"What mixes well after *Bicep – Glue*?"**

> **"Plan a 90-minute peak-time set that builds to 130 BPM. Skip anything I played at my last two gigs."**

> **"Find my duplicates and merge them, keeping the copy with my cues."**

There are [many more recipes](docs/guide/recipes.md), grouped by the moment you're in, and a [gallery](docs/guide/gallery.md) for sharing yours.

## What it can do

| | |
|---|---|
| **Search** | Plain English ("dark techno 124-128, 8A, never played out"), typos forgiven, plus tracks that *sound* alike |
| **Plan sets** | Follows an energy curve, stays in key and in tempo, and learns from mixes you've played before |
| **Mix advice** | Where to mix out, where to cue, how many bars to blend, and why two tracks work together |
| **Gig prep** | Checks files, analysis, cues and your USB stick, then writes a printable set sheet |
| **Look back** | What you played, how your sets have changed, and favourites you've forgotten. *"Make my DJ Wrapped"* turns a year into images to post |
| **Import** | Matches Spotify, Beatport and SoundCloud playlists to your library and lists what's missing |
| **Tidy up** *(beta)* | Playlists, folders, ratings, genres, My Tags, cues and duplicates, with preview and undo |
| **Convert and repair** *(beta)* | [Moves playlists and cues](docs/guide/convert-and-repair.md) to and from Serato, Traktor and Engine DJ, relinks missing files, suggests cues, fills empty tags |
| **USB export** *(beta)* | Writes a stick in the format CDJs read |
| **Stream Deck** | 11 keys and 4 dials: next track, time left, key wheel, mix picks. They follow along as you play |
| **Plugins** *(beta)* | [Add your own](docs/guide/plugins.md) tools, crates, set shapes and Stream Deck keys |

Playing tonight? Say *"booth mode"* for big buttons, a dark screen and one-line answers.

## Install

You need Rekordbox 6 or 7, opened at least once on the same computer.

### Claude desktop app

1. Download [`Rekordbox-Companion.mcpb`](https://github.com/byw1/rekordbox-mcp/releases/latest/download/Rekordbox-Companion.mcpb) and double-click it.
2. Press **Install**.
3. Ask Claude *"Check my Rekordbox setup."* You'll see **✓ Library connected**, or a plain-English fix.

### Stream Deck

1. Download the [Stream Deck plugin](https://github.com/byw1/rekordbox-mcp/releases/latest/download/com.byw1.rekordbox-companion.streamDeckPlugin) and double-click it. You need the Stream Deck app 7.1 or newer.
2. Drag the **Rekordbox Companion** keys onto your deck. The [Stream Deck guide](docs/streamdeck.md) has layouts to copy.

### Claude Code

```
/plugin install rekordbox-companion --marketplace byw1/rekordbox-mcp
```

<details>
<summary><b>Other AI apps, Homebrew and the command line</b></summary>

<br>

It's a standard [MCP](https://modelcontextprotocol.io) server, so it works with any app that can start one. With Node 20 or newer, use this as the server command:

```bash
npx -y https://github.com/byw1/rekordbox-mcp/releases/latest/download/rekordbox-companion.tgz
```

In most apps' settings that looks like this:

```json
{
  "mcpServers": {
    "rekordbox": {
      "command": "npx",
      "args": ["-y", "https://github.com/byw1/rekordbox-mcp/releases/latest/download/rekordbox-companion.tgz"]
    }
  }
}
```

Guides: [each AI app, step by step, and local models](docs/guide/ai-apps.md), the [command line, no AI needed](docs/guide/command-line.md) and [Linux](docs/guide/linux.md). They say which apps we've tested.

With Homebrew, the server command is then `rekordbox-companion`:

```bash
brew tap byw1/rekordbox-mcp https://github.com/byw1/rekordbox-mcp
brew install byw1/rekordbox-mcp/rekordbox-companion
```

On Windows without Node, download [`rekordbox-companion-windows-x64.zip`](https://github.com/byw1/rekordbox-mcp/releases/latest/download/rekordbox-companion-windows-x64.zip), unzip it and use the full path to `rekordbox-companion.exe` as the command.

</details>

Something not working? The [troubleshooting guide](docs/troubleshooting.md) covers external drives, unusual folders and Mac privacy settings. There's also a [Windows guide](docs/windows.md).

## Is it safe for my library?

- **Reading never changes anything.** It works from a private copy in memory, even while Rekordbox is open.
- **You approve every library change.** You see a preview first. It then writes only while Rekordbox is closed, after a verified backup, and *"undo that"* puts the backup back.
- **You can lock it.** Read-only mode, one switch in the settings, turns off every change to your library and USB sticks.
- **Editing, cues and USB export are in beta.** They pass their tests, including edit and undo on a copy of a real Rekordbox 7.3 library, but few people have used them yet. Test a USB stick on a player before a gig.
- **Your library stays on your computer.** Your AI app sees only the answers to what you ask. There's no account, and usage statistics are off unless you turn them on.

See what has been tested in [compatibility](docs/compatibility.md) and [benchmarks](docs/benchmarks.md). Choosing between tools? Here's [how it compares with other Rekordbox tools](docs/comparison.md).

## Privacy Policy

Your library is never uploaded by Rekordbox Companion. It makes three kinds of network request: an optional daily check for a new version, downloading a public playlist page when you ask it to import one, and an online tag lookup that is off until you allow it. The lookup sends a track's artist and title to MusicBrainz. The full policy is in [docs/privacy.md](docs/privacy.md).

## Contribute

You don't need Rekordbox or a Stream Deck: the repo can generate a realistic sample library.

```bash
npm install && npm run build && npm test
npm run sample-library
```

Start with [CONTRIBUTING.md](CONTRIBUTING.md), the [architecture tour](docs/guide/architecture.md) or a [good first issue](https://github.com/byw1/rekordbox-mcp/labels/good%20first%20issue). The [tool reference](docs/reference/tools.md), [roadmap](ROADMAP.md) and [changelog](CHANGELOG.md) have the details.

If it saves you time before a gig, a ⭐ helps other DJs find it.

## Credits

Built on the reverse-engineering work of [pyrekordbox](https://github.com/dylanljones/pyrekordbox) (MIT) and [Deep Symmetry](https://djl-analysis.deepsymmetry.org/). See [third-party notices](THIRD_PARTY_NOTICES.md).

Rekordbox is a trademark of AlphaTheta Corporation. This project is unofficial and not affiliated with AlphaTheta or Pioneer DJ. [MIT licence](LICENSE).

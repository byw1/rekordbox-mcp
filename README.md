<p align="center"><img src="packages/mcp/assets/icon.png" width="96" alt=""></p>

<h1 align="center">Rekordbox Companion</h1>

<p align="center">Talk to your Rekordbox library in Claude, and keep your next track on your Stream Deck.<br>
Fast, read-only, and set up in about a minute. No terminal, no Python, no keys to download.</p>

---

## What it does

**In Claude**, ask things like:

- "What's in my library?" (you get a little dashboard right in the chat)
- "Find tracks around 124–128 BPM that mix with *Bicep – Glue*."
- "What did I play at my last gig?"
- "Build me a 12-track warm-up from my House playlist that ends around 126 BPM, and save it."
- "Show me *Glue*." (you get the waveform, phrases like intro and chorus, and your hot cues)
- "Find duplicates and tracks I never analysed."

**On your Stream Deck**, four keys:

| Key | Shows | Press to |
|---|---|---|
| **Last Played** | The last track in your Rekordbox history, with BPM and key | Refresh |
| **Next Up** | The next track of the set you saved in Claude, or the best harmonic mix after your last track | Move forward |
| **Step Back** | Where you are in the set | Go back one |
| **Set Progress** | Set name, track 3/12, minutes left | Restart the set |

Keys are coloured like the Camelot wheel, so compatible keys look alike at a glance.

## Set up (about a minute)

You need Rekordbox 6 or 7 on a Mac or Windows PC, plus the **Claude desktop app** and/or the **Stream Deck app**.

1. Download the two files from the [latest release](https://github.com/byw1/rekordbox-mcp/releases/latest):
   `Rekordbox-Companion.mcpb` and `com.byw1.rekordbox-companion.streamDeckPlugin`.
2. **Claude:** double-click `Rekordbox-Companion.mcpb`. Claude opens and shows an **Install** button. Click it. That's it: it finds your library by itself.
3. **Stream Deck:** double-click the `.streamDeckPlugin` file. Stream Deck installs it. Drag the **Rekordbox Companion** keys onto your deck. The settings panel shows **Library connected ✓**.

Then ask Claude: *"Check my Rekordbox setup."* You get a checklist ending in **✓ Library connected · 12,431 tracks**,
or a plain-English fix if something's off (drive not plugged in, Rekordbox never opened, Rekordbox 5, Mac privacy settings…).

> Libraries on external drives are found automatically while the drive is connected. If yours lives somewhere unusual,
> set the folder in Claude under Settings → Extensions → Rekordbox Companion, or in the Stream Deck key's settings under "Library location".
> More help: [troubleshooting guide](docs/troubleshooting.md).

## Safe by design

- **Your Rekordbox library is never modified.** Both apps read the library file, decrypt a private copy in memory, and work from that. There is no code path that writes to Rekordbox's files.
- It works while Rekordbox is open, and picks up changes a few seconds after Rekordbox saves them.
- Everything runs on your computer. Nothing is uploaded anywhere.
- The only files it writes are its own: saved sets (in a "Rekordbox Companion" folder in your app data) and playlist files you can import into Rekordbox (File → Import → Import Playlist), saved to `Music/Rekordbox Companion`.

## How it works

```
                 ┌──────────────────────────────┐
  master.db ───▶ │  core (TypeScript)           │
  (read only)    │  • SQLCipher decrypt in JS   │
  ANLZ files ──▶ │  • SQLite in WebAssembly     │
                 │  • in-memory track index     │
                 └──────┬───────────────┬───────┘
                        │               │
        Claude extension (.mcpb)   Stream Deck plugin
        12 tools + in-chat panel   4 keys + settings panel
                        │               │
                        └── shared sets folder ──┘
```

- **No native code.** Decryption uses Node's built-in crypto, and SQLite runs as WebAssembly, so one build works on every Mac and PC, inside Claude's and Stream Deck's own Node runtimes.
- **Fast.** A 30,000-track library loads in under a second, and searches take about 1–2 ms.
- **Tools:** `check_setup`, `library_overview`, `search_tracks`, `get_track`, `list_playlists`, `get_playlist`, `play_history`, `suggest_next_tracks`, `build_set`, `saved_sets`, `library_health` and `query_library` (read-only SQL for anything else).

## Develop

```bash
npm install
npm run build      # builds core, out/Rekordbox-Companion.mcpb and out/*.streamDeckPlugin
npm test           # unit + end-to-end tests (real SQLCipher fixtures, stdio MCP, fake Stream Deck)
node scripts/preview-panel.mjs   # screenshots of the in-chat panel (needs Chrome)
```

Website: `docs/` is the download page, published to GitHub Pages by `.github/workflows/pages.yml`
(turn on once: Settings → Pages → Source "GitHub Actions", then set repository variable `PAGES_ENABLED=true`).

Layout: `packages/core` (library reader), `packages/mcp` (Claude extension), `packages/streamdeck` (Stream Deck plugin).
Test fixtures are regenerated with `python3 scripts/make_fixtures.py <pyrekordbox master_unlocked.db>` (needs `sqlcipher3-binary`).

## Roadmap

- Smart playlist contents
- Write support, done carefully: staged changes you approve in the chat panel, applied only while Rekordbox is closed, with an automatic backup and undo
- Stream Deck + dials (scroll suggestions, nudge set position)
- Listing in the Elgato Marketplace and Claude's extension directory (copy and images ready in [docs/listing](docs/listing/README.md))
- Code-signed installers

## Credits

Built on the reverse-engineering work of [pyrekordbox](https://github.com/dylanljones/pyrekordbox) (MIT) and
[Deep Symmetry](https://djl-analysis.deepsymmetry.org/). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Rekordbox is a trademark of AlphaTheta Corporation. This project is unofficial and not affiliated with AlphaTheta or Pioneer DJ.

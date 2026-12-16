<p align="center"><img src="packages/mcp/assets/icon.png" width="96" alt=""></p>

<h1 align="center">Rekordbox Companion</h1>

<p align="center">Talk to your Rekordbox library in Claude, and keep your next track on your Stream Deck.<br>
Fast, safe, and set up in about a minute. No terminal, no Python, no keys to download.</p>

<p align="center"><img src="docs/demo/claude-panel.gif" width="420" alt="Asking Claude to check setup, show the library, build a set, plan mixes and preview a playlist change"> <img src="docs/demo/streamdeck.gif" width="420" alt="Stream Deck keys following a planned set track by track"></p>

---

## What it does

**In Claude**, ask things like:

- "What's in my library?" (you get a little dashboard right in the chat)
- "Find tracks around 124–128 BPM that mix with *Bicep – Glue*."
- "What did I play at my last gig?"
- "Build me a 12-track warm-up from my House playlist that ends around 126 BPM, and save it."
- "Show me *Glue*." (you get the waveform, phrases like intro and chorus, and your hot cues, plus ▶ buttons to hear it from your cue, the drop or the outro)
- Every track list and set in the panel has a ▶ preview: a mini waveform with a moving playhead and a 15-second clip (MP3, WAV and AIFF)
- "Find duplicates and tracks I never analysed."
- "Make a playlist called *Sunday Sunset* from those, rate them 4 stars and tag them *Warm up*." (you see exactly what will change first, and can undo it)
- "Export my Gigs folder as Rekordbox XML." / "Import the playlists from this rekordbox.xml."
- "Plan a 90-minute peak-time set that builds to 130 BPM. Skip anything I played at my last two gigs." (you get an energy curve you can drag to reorder)
- "Make me a set shaped like my last gig, but with different tracks."
- "How should I mix these two?" (exact mix-out point, where to cue, how many bars to blend, and a technique for the key change)
"- "Someone asked for *Gypsy Woman*. How do I get there from what's playing in 3 tracks?" (the smoothest route that walks the key and tempo over)
- "Teach me why these two mix." (the Camelot relationship, pitch change, energy and phrasing in plain words)
- "Plan a 2-hour wedding set." (venue profiles for club, bar, wedding, festival, warm-up, afterhours, corporate, rooftop and radio shape the curve, tempo and how familiar the tracks are)
- "Get my Friday set ready." (checks every track: file there, analysed, cues set, CDJ-friendly format; checks the USB stick has everything with the current beat grid; writes a printable set sheet with start times, mix notes and a packing list)
- "What's on my USB stick, and what's missing from it?" (reads the stick's Rekordbox export and compares it with your laptop)
- "Put my Friday set on this USB stick." (copies the music and its analysis and writes the library CDJs read, so you can plug in and play; you see a plan first, and a stick Rekordbox wrote is never overwritten without your OK and a backup)
- "Import this Spotify playlist." (also Beatport charts and playlists, SoundCloud sets, or a pasted tracklist or CSV: each track is matched to your library, remixes and edits told apart, with buy links for what's missing and a Rekordbox playlist one confirm away)
- "How have my sets changed this year?" (a month-by-month timeline of tempo, energy, genres, set length and new music, with the big shifts and milestones called out)
- "Recap last night's gig and make me a card to post." (stats, peak moment, debuts and comebacks, smoothest mix, and a 1080×1350 recap image)
- "Dig up tracks I've forgotten that fit my sound." (Deep cuts: unplayed for a year, but in your styles and mixing into your recent sets)
- "Merge my duplicates." (each duplicate folds into the copy with your cues, keeping playlists, play history, My Tags and play counts; previewed and undoable)
- "Suggest My Tags for my untagged tracks." (learns what your tags mean from how you already use them)
- "What do my past gigs say about how I play?" (signature transitions, go-to tracks, favourites you've forgotten)
- "Show me my crates." (fresh unplayed tracks, forgotten gems, peak-time weapons, warm-up selectors, genre × BPM clusters)

Claude also gets ready-made workflows: **Plan a gig**, **What should I play next?**, **Someone asked for a track**, **Teach me this mix**, **Review my last gig**, **Tidy my library** and **Dig through my crates**.

**How the smarts work:** every track gets an energy level from 1 to 10. If you tag energy yourself (a My Tag like "Peak time", or "Energy 7" in the comment, as Mixed In Key writes it), that wins; otherwise it's estimated from genre and BPM. Sets are planned with a beam search that follows an energy curve while keeping every mix harmonic and in tempo, and gives a bonus to transitions you've actually played before in your Rekordbox history.

**On your Stream Deck**, eleven keys and four Stream Deck + dials:

<p align="center"><img src="docs/img/streamdeck-keys.png" width="640" alt="Rekordbox Companion keys and touch strip"></p>

| Key | Shows | Tap | Hold |
|---|---|---|---|
| **Last Played** | Last track in your Rekordbox history, BPM and key. While it's playing it switches to **On Air** with a countdown | Refresh | |
| **Next Up** | Next track of the set you saved in Claude, or the best mix after your last track | Move forward | |
| **Step Back** | The track you're on in the set | Go back one | |
| **Set Progress** | Set name, track 3/12, minutes left | Refresh | Restart the set |
| **Mix Pick** | Best next track by intent: best match, energy up, energy down, same key or key boost; optionally only from one playlist | Next pick | Switch mode |
| **Key Wheel** | Camelot wheel lit up around the key you just played | Refresh | |
| **Set Timer** | Stopwatch for your set, plus minutes of set left | Start / pause | Reset |
| **Session Stats** | Tonight's tracks played, BPM journey and % of mixes in key | Flip view | |
| **Set Picker** | Sets you saved from Claude | Next set | Load it |
| **Track Clock** | Time left on the track on air; amber when a mix is coming up, flashing red when it's due | Refresh | Re-sync ("I just started this track") |
| **Ask Claude** | One press opens Claude with your favourite prompt, filled in with what you're playing | Ask | |

| Dial (Stream Deck +) | Turn | Push | Touch |
|---|---|---|---|
| **Mix Dial** | Scroll picks for the track you just played | Change mode | Back to top |
| **Set Dial** | Step through your set | Sync to what you last played | Long-touch: restart |
| **BPM Finder** | Change BPM, see matching tracks | Only tracks in key | Next result (long-touch: reset) |
| **Set Timeline** | Your whole set as energy bars; move the cursor | Jump the set to the cursor | Back to now |

**Auto-follow:** when you play the next track of your set in Rekordbox, every key moves along by itself. Turn it off in any key's settings.

Keys are coloured like the Camelot wheel, so compatible keys look alike at a glance.

**Mix cues:** Rekordbox logs a track to its history about 30 seconds after it starts, and the plugin picks that up the moment it's written. From there it counts down to the end of the track, so Track Clock, Last Played, Next Up and the Set Timeline warn you when it's time to mix. Suggested layouts, cue settings and the MIDI groundwork are in [docs/streamdeck.md](docs/streamdeck.md).

## Set up (about a minute)

You need Rekordbox 6 or 7 on a Mac or Windows PC, plus the **Claude desktop app** and/or the **Stream Deck app**.

1. Download the two files from the [latest release](https://github.com/byw1/rekordbox-mcp/releases/latest):
   `Rekordbox-Companion.mcpb` and `com.byw1.rekordbox-companion.streamDeckPlugin`.
2. **Claude:** double-click `Rekordbox-Companion.mcpb`. Claude opens and shows an **Install** button. Click it. That's it: it finds your library by itself.
3. **Stream Deck:** double-click the `.streamDeckPlugin` file. Stream Deck installs it. Drag the **Rekordbox Companion** keys onto your deck. The settings panel shows **Library connected ✓**.

The first time you use it, ask Claude *"Show me around"* (or pick **Show me around** from the prompt menu): a short welcome tour finds your library, lets you pick a look and offers things to try with one tap.

Or ask Claude: *"Check my Rekordbox setup."* You get a checklist ending in **✓ Library connected · 12,431 tracks**,
or a plain-English fix if something's off (drive not plugged in, Rekordbox never opened, Rekordbox 5, Mac privacy settings…).

> Libraries on external drives are found automatically while the drive is connected. Got more than one library, or a USB stick? Ask *"switch library"* and tap the one you want. If yours lives somewhere unusual,
> set the folder in Claude under Settings → Extensions → Rekordbox Companion, or in the Stream Deck key's settings under "Library location".
> More help: [troubleshooting guide](docs/troubleshooting.md).

## In the DJ booth

Say *"booth mode"* before you play. The panel turns dark and high-contrast with big buttons that are easy to hit in a dark booth, and Claude answers in one short line, easy to glance at or hear with voice input (*"Glue by Bicep (8A, 130), or Opal by Bicep"*). Say *"normal answers"* to switch back. The ◐ button in the panel's corner switches the look any time.

## Safe by design

- **Reading never changes anything.** Both apps decrypt a private copy of the library in memory and work from that. It works while Rekordbox is open and picks up changes a few seconds after Rekordbox saves.
- **Changes are previewed, confirmed, backed up and undoable.** When you ask Claude to change your library (playlists, folders, track order, ratings, colours, comments, My Tags):
  1. Claude shows a preview in the chat of exactly what will change. Nothing is written yet.
  2. You confirm (the **Apply** button, or Claude's confirmation prompt).
  3. It only writes while Rekordbox is **closed**, and only if the library is still exactly what was previewed.
  4. It first saves a verified backup of your library, then writes a re-encrypted copy, checks it reads back correctly, and swaps it in atomically.
  5. "Undo that" (or the **Undo** button) puts the backup back. *"Show my changes"* opens a timeline of every change, where you can roll back to any point with one tap. Backups live in the Rekordbox Companion folder (`backups/`); the last 30 are kept.
- **Rekordbox XML export is always safe**: it writes a separate `rekordbox.xml` file (to `Music/Rekordbox Companion`) that you can open in Rekordbox under Preferences → Advanced → Database → rekordbox xml, even while Rekordbox is running.
- Everything runs on your computer. Nothing is uploaded anywhere. (Importing a playlist link downloads that public page; see [privacy](docs/privacy.md).)

## How it works

```
                 ┌──────────────────────────────┐
  master.db ◀──▶ │  core (TypeScript)           │
  (writes only   │  • SQLCipher decrypt in JS   │
   via editor)   │                              │
  ANLZ files ──▶ │  • SQLite in WebAssembly     │
                 │  • in-memory track index     │
                 └──────┬───────────────┬───────┘
                        │               │
        Claude extension (.mcpb)   Stream Deck plugin
        12 tools + in-chat panel   11 keys, 4 dials + panel
                        │               │
                        └── shared sets folder ──┘
```

- **No native code.** Decryption uses Node's built-in crypto, and SQLite runs as WebAssembly, so one build works on every Mac and PC, inside Claude's and Stream Deck's own Node runtimes.
- **Fast.** A 30,000-track library loads in under a second, and searches take about 1–2 ms.
- **Tools:** `check_setup`, `library_overview`, `search_tracks`, `get_track`, `list_playlists`, `get_playlist`, `play_history`, `suggest_next_tracks`, `build_set` (energy-curve set planner), `plan_transitions` (phrase-aware mix points), `gig_insights`, `smart_crates`, `saved_sets`, `library_health` and `query_library` (read-only SQL for anything else).
- **Prompts:** `plan-gig`, `next-track`, `review-last-gig`, `tidy-library`, `dig-crates`.
- **DJ brain:** `packages/core/src/dj.ts` (energy, transition scoring, set planning, duplicates, cleanup, crates). Plans a 3-hour set from a 30,000-track library in about a second.
- **Write tools:** `edit_library` (preview a batch of changes), `apply_library_edit`, `undo_library_edit`, `edit_history`, `export_rekordbox_xml` and `import_rekordbox_xml`. Writes re-encrypt the library with the same SQLCipher 4 settings Rekordbox uses, bump Rekordbox's change counters (USN) and keep `masterPlaylists6.xml` in step, the same way pyrekordbox does.

## Develop

```bash
npm install
npm run build      # builds core, out/Rekordbox-Companion.mcpb and out/*.streamDeckPlugin
npm test           # unit + end-to-end tests (real SQLCipher fixtures, stdio MCP, fake Stream Deck)
npm run sample-library            # a realistic made-up library in ./sample-library (no Rekordbox needed)
npm run docs:tools                # regenerate docs/reference/tools.md from the built extension
npm run docs:build                # build the website into _site/
node scripts/preview-panel.mjs   # screenshots of the in-chat panel (needs Chrome)
```

Website: `docs/` is the download page, published to GitHub Pages by `.github/workflows/pages.yml`
(turn on once: Settings → Pages → Source "GitHub Actions", then set repository variable `PAGES_ENABLED=true`).

Layout: `packages/core` (library reader), `packages/mcp` (Claude extension), `packages/streamdeck` (Stream Deck plugin).
Test fixtures are regenerated with `python3 scripts/make_fixtures.py <pyrekordbox master_unlocked.db>` (needs `sqlcipher3-binary`).

## Roadmap

See [ROADMAP.md](ROADMAP.md): 40 ideas, from golden tests across Rekordbox versions to a plugin API, with the status of each and the issue to follow.

## Contributing

Contributions are welcome, and you don't need Rekordbox or a Stream Deck: `npm run sample-library` generates a realistic, encrypted test library.
Start with [CONTRIBUTING.md](CONTRIBUTING.md), the [architecture tour](docs/guide/architecture.md), and the [good first issues](https://github.com/byw1/rekordbox-mcp/labels/good%20first%20issue).
Docs: [recipes](docs/guide/recipes.md) · [tool reference](docs/reference/tools.md) · [changelog](CHANGELOG.md) · [security](SECURITY.md).

## Credits

Built on the reverse-engineering work of [pyrekordbox](https://github.com/dylanljones/pyrekordbox) (MIT) and
[Deep Symmetry](https://djl-analysis.deepsymmetry.org/). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Rekordbox is a trademark of AlphaTheta Corporation. This project is unofficial and not affiliated with AlphaTheta or Pioneer DJ.

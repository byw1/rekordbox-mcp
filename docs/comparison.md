# How Rekordbox Companion compares

There are several good ways to manage a Rekordbox library with an AI assistant or a separate app. This page says plainly where this project is stronger, where it is weaker, and when to pick something else.

Checked on 22 December 2026 from each project's own pages. Projects change, so follow the links before you decide. Spotted a mistake? [Tell us](https://github.com/byw1/rekordbox-mcp/issues/new/choose) and we'll fix it.

## At a glance

| | Rekordbox Companion | [reklawdbox](https://github.com/ryan-voitiskis/reklawdbox) | [davehenke/rekordbox-mcp](https://glama.ai/mcp/servers/davehenke/rekordbox-mcp) | [Rekordbox Smart MCP](https://glama.ai/mcp/servers/interfluve-wav/rekordbox-smart-mcp) | [Lexicon](https://www.lexicondj.com/) |
|---|---|---|---|---|---|
| What it is | Claude extension and Stream Deck plugin | MCP server and command line | MCP server | MCP server | Desktop app for DJ libraries, no AI chat mentioned |
| Price | Free, MIT | Free, MIT | Free, MIT | Free, MIT | Free to convert a library; [paid plans](https://www.lexicondj.com/pricing) to edit |
| Computers | Mac and Windows; Linux for [copied libraries and USB sticks](guide/linux.md) | Apple Silicon Macs | Not stated | Finds the library on Mac, Windows and Linux | Mac, Windows and Linux |
| Rekordbox | 6 and 7 | 7 | 6 and 7 | 6 and 7 | 5, 6 and 7, plus Serato, Traktor, VirtualDJ, Engine DJ and djay |
| Install | Double-click a file | Homebrew, then a setup command | Python and uv | Node.js build, then a config edit | Normal app installer |
| How changes reach Rekordbox | Written to the library after a preview, with a backup and undo (**beta**) | You import an XML file; the server never writes to the library | Written to the library, with automatic backups | Written to an XML library, with backups and rollback | Syncs to each DJ app |
| Can be locked to read-only | Yes, one switch | The library is always read-only | Not stated | Not stated | Not stated |
| Analyses the audio itself | No, uses Rekordbox's analysis | **Yes**, tempo, key, structure and more | No, uses Rekordbox's | Not stated | Generates cue points (Ultimate plan) |
| Fills in missing tags from the web | Yes, year, label and genre from MusicBrainz, off until you allow it (**beta**) | **Yes**, Discogs, MusicBrainz and Bandcamp | Not stated | No, it says it uses no outside services | **Yes** (Ultimate plan) |
| Adds new music to the collection | No, use Rekordbox | Prepares tags and artwork before import | **Yes** | Not stated | **Yes**, watch folder (Ultimate plan) |
| Writes a USB stick for CDJs | Yes (**beta**, not yet confirmed on a CDJ) | Not stated | Not stated | Not stated | Converts Pioneer USB |

"Not stated" means we didn't find it on the project's page. It doesn't mean the project can't do it.

## Where this project is weaker

- **It's new.** Library editing, cue editing and USB export are beta. They pass our automated tests, but nobody has confirmed them yet in the real Rekordbox app or on real players. See the [open results](hardware-tests.md).
- **It doesn't listen to your music.** Energy, similar tracks and mix points come from Rekordbox's analysis, your tags and your play history. If Rekordbox got a beat grid wrong, so will we (though `check_analysis` tries to spot it).
- **It is built around Rekordbox.** It can [convert playlists and cues](guide/convert-and-repair.md) to and from Serato, Traktor and Engine DJ (**beta**), but it doesn't keep several DJ apps in sync. Lexicon does.
- **It needs Claude or another MCP app** for the chat features, so what you ask, and the track details in the answers, go to that AI company.
- **It relies on an unofficial format.** Like the other tools that open the library directly, it can break when Rekordbox changes. [Compatibility](compatibility.md) shows which versions have been checked.

## When to pick something else

- **You want real audio analysis or deeper tag enrichment and have an Apple Silicon Mac:** try reklawdbox.
- **You never want any tool to write to your library:** reklawdbox works that way by design. Here, turn on Read-only mode for the same result.
- **You use several DJ apps side by side, or want an app with support and cloud backup:** try Lexicon.
- **You write Python and want to build your own tool:** use [pyrekordbox](https://github.com/dylanljones/pyrekordbox). We learned the file formats from it.
- **You only need playlists, cues and USB export:** Rekordbox does those itself, and its own USB export is the safest choice for a gig.

## When this one fits

You use Rekordbox 6 or 7 on a Mac or Windows PC, you want to ask questions in plain words without opening a terminal, and you'd like set planning, gig prep and your next track on a Stream Deck in the same place.

Speed and reply-size measurements are on the [benchmarks page](benchmarks.md).

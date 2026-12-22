# Privacy

Rekordbox Companion runs entirely on your computer.

- **Reading.** It reads your Rekordbox library (`master.db` and analysis files) into a private copy in memory. Reading never changes them.
- **Changing.** It changes your library only when you ask Claude to and confirm a preview, only while Rekordbox is closed,
  and only after it has saved a verified backup in its own folder. Every change can be undone.
- **Read-only mode.** Turn it on in the Claude extension settings (or set `RBC_READ_ONLY=1`) and the app refuses every change to your Rekordbox library,
  its analysis files or a USB stick. Saved sets and files you ask to export still work. A community plugin you already turned on is its own program, which this switch cannot fully control.
- **Its own files.** Saved sets, the change history, backups and the diagnostics reports you ask for live in its app-data folder
  (`~/Library/Application Support/Rekordbox Companion` on a Mac, `%APPDATA%\Rekordbox Companion` on Windows).
  Playlist files you ask for go in `Music/Rekordbox Companion`, and so do the images, set pages and tracklists you ask for. They are never uploaded; you decide what to post.
- **Health scores.** Each time you ask for a library score, the date, track count and scores are kept in `health-scores.json` in the app-data
  folder so it can show a before and after. No track names are in it.
- **Startup cache.** So it starts instantly, it keeps a copy of the library details it reads (titles, artists, BPM, keys,
  playlists, history, cues) in `cache/` in that same folder, readable only by your user account.
  It is rebuilt whenever Rekordbox changes the library. Deleting the folder is always safe; `RBC_CACHE=off` in the
  environment turns the cache off.
- **Network.** On its own, the only request it makes is an optional check for a newer version: at most once a day, one anonymous
  request to GitHub's public releases API (`api.github.com/repos/byw1/rekordbox-mcp/releases/latest`), with no
  information about you or your library. Turn it off with **Check for updates** in the Claude extension settings or any
  Stream Deck key's settings. When you ask Claude to import a Spotify, Beatport or SoundCloud playlist link, it
  downloads that one public page (no account or key, nothing about your library is sent); matching happens on your computer. It never downloads or installs anything by itself.
- **Tag lookup (off until you allow it).** `look_up_tags` finds missing years, labels and genres on
  [MusicBrainz](https://musicbrainz.org), a free non-profit music database. When you turn it on, the **artist and title** of each
  track it looks up are sent to `musicbrainz.org`, one request a second, with a generic program name. Nothing else is sent:
  no file names, paths, playlists, play history, account or name. As with any website, MusicBrainz sees your IP address
  ([its privacy policy](https://metabrainz.org/privacy)). Answers are kept for 60 days in `cache/musicbrainz.json` so nothing is asked twice.
  Tell Claude *"turn off online tag lookup"* to stop; `RBC_ONLINE_LOOKUP=off` in the environment blocks it for good.
- **Plugins.** [Community plugins](guide/plugins.md) are off until you turn one on. A plugin is someone else's code and could
  use the network or your files, so only turn on ones you trust.
- **No tracking by default.** There are no accounts, and anonymous usage statistics are **off** unless you turn them on (see below).
- **Claude.** The answers to your questions (track names, BPM, keys and so on) are shared with Claude as part of your
  conversation, under Anthropic's privacy policy. Nothing else from your library is sent.
- **Other AI apps.** The same goes for [any other AI app](guide/ai-apps.md) you add it to, under that company's privacy policy.
  With a local model, or on the [command line](guide/command-line.md), your library details stay on your computer.

## Usage statistics (opt-in)

If you turn on *Share anonymous usage statistics* in the extension settings, or ask Claude to turn usage stats on, the extension counts per day:

- which of its tools ran, whether they worked and roughly how long they took (buckets such as "under 1 second")
- the kind of error, never its text (for example "Rekordbox was open")
- app version, operating system, Rekordbox database version and a library size bucket (for example "5k–20k tracks")
- a random id created when you opt in, so days can be counted together. It is not linked to you or your Claude account.

It never collects track, artist, playlist or file names, folder paths, search text, anything you type, your name or email. Every value is checked against an allow-list before it is stored, so free text can't slip in.

Everything waiting to be sent is in a readable file (`telemetry/pending.json` in the app-data folder); ask Claude *"show my usage stats"* to see it. Turning statistics off deletes the id and anything not yet sent. `RBC_TELEMETRY=off` in the environment turns them off for good, for managed machines.

There is no statistics server yet, so today nothing leaves your computer even with statistics on. If the project adds one, its address will be listed here and in the release notes before any data is sent.

## Sharing a library check

When you ask Claude to *"check my library and share the result"*, the extension tests a temporary copy of your library, deletes the copy, and shows you a short report: versions, rounded counts, timings and pass/fail. It has no track, artist, playlist or file names. A button opens a GitHub form with the report filled in. Nothing is sent until you press Submit there. The post is public and shows your GitHub username.

## Diagnostics reports

When you ask Claude to *"create a diagnostics report"*, the extension saves a Markdown file you can attach to a bug report. It contains versions, your operating system, library size, the Rekordbox database layout (table and column names), setup and file checks, and recent error messages. Your home folder and user name become `~` and `<user>`, the library and app folders become `<library folder>` and `<companion folder>`, and quoted names, file names and email addresses are removed. Nothing is sent: you decide whether to attach it.

## Contact

Questions about privacy: [open an issue](https://github.com/byw1/rekordbox-mcp/issues), or use GitHub's private [security report form](https://github.com/byw1/rekordbox-mcp/security/advisories/new) for anything sensitive.

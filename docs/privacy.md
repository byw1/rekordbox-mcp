# Privacy

Rekordbox Companion runs entirely on your computer.

- **Reading.** It reads your Rekordbox library (`master.db` and analysis files) into a private copy in memory. Reading never changes them.
- **Changing.** It changes your library only when you ask Claude to and confirm a preview, only while Rekordbox is closed,
  and only after it has saved a verified backup in its own folder. Every change can be undone.
- **Its own files.** Saved sets, the change history and backups live in its app-data folder
  (`~/Library/Application Support/Rekordbox Companion` on a Mac, `%APPDATA%\Rekordbox Companion` on Windows).
  Playlist files you ask for go in `Music/Rekordbox Companion`.
- **Network.** The only request it makes is an optional check for a newer version: at most once a day, one anonymous
  request to GitHub's public releases API (`api.github.com/repos/byw1/rekordbox-mcp/releases/latest`), with no
  information about you or your library. Turn it off with **Check for updates** in the Claude extension settings or any
  Stream Deck key's settings. It never downloads or installs anything by itself.
- **No tracking.** There are no analytics, accounts or telemetry.
- **Claude.** The answers to your questions (track names, BPM, keys and so on) are shared with Claude as part of your
  conversation, under Anthropic's privacy policy. Nothing else from your library is sent.

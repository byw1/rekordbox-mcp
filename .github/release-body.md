**Rekordbox Companion** lets you talk to your Rekordbox library in Claude and other AI apps, and keeps your next track on your Stream Deck. It works with Rekordbox 6 and 7 on Mac and Windows.

## Install

**Claude desktop app:** download `Rekordbox-Companion.mcpb` below, double-click it and press **Install**. Then ask Claude *"Check my Rekordbox setup."*

**Stream Deck:** download `com.byw1.rekordbox-companion.streamDeckPlugin` below and double-click it.

Other ways to install are in the [README](https://github.com/byw1/rekordbox-mcp#install). Stuck? See [troubleshooting](https://github.com/byw1/rekordbox-mcp/blob/main/docs/troubleshooting.md).

## Good to know

- **Reading is safe.** It works from a private copy of your library.
- **Changing your library is in beta.** That covers playlists, ratings, tags, cues and USB export. Every library change is previewed, backed up and undoable, and has been tested on a copy of a real Rekordbox 7.3 library, but not yet on many people's setups. Try a USB stick on a player before you rely on it at a gig.
- **The installers aren't signed with a paid certificate**, so Claude may call the extension unverified. `SHA256SUMS.txt` is attached, and `gh attestation verify <file> --repo byw1/rekordbox-mcp` proves GitHub built a file from this release's code ([details](https://github.com/byw1/rekordbox-mcp/blob/main/docs/signing.md)).

Found a problem? [Open an issue](https://github.com/byw1/rekordbox-mcp/issues/new/choose).

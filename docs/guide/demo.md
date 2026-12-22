# Try it without Rekordbox

**Quickest way:** open the [live demo](https://byw1.github.io/rekordbox-mcp/try/). It runs the real server and panel in your browser on a made-up library, with nothing to install and nothing uploaded. There is no AI on that page, so simple word rules pick the tool; the rest of this guide is about trying it in Claude or another AI app.

Demo mode gives you a made-up library to play with: 400 invented tracks with waveforms, beat grids, phrases, cues, playlists and a dozen past gigs, plus a few problems (a duplicate, some missing files) for the clean-up tools to find. You don't need Rekordbox, and nothing is downloaded: the library is built on your computer the first time, in about a second.

## Turn it on

- **In Claude:** say *"Use the demo library."* If no Rekordbox library is found, the panel also shows a **Try the demo library** button.
- **From a terminal or another AI app:** set `RBC_DEMO=1` when starting the server.

Say *"Go back to my own library"* to leave.

## Things to try

- What mixes well after the last track I played?
- Build me a 60-minute warm-up set
- Review my last gig
- Dark techno 128-134, never played out
- Make a playlist called Sunday Sunset with four deep house tracks, then undo it
- Find duplicates and missing files

## Good to know

- Changes work for real, with a preview, a backup and undo, but only ever on the demo library.
- Sets, undo history and backups from the demo stay in the demo's own folder. Your own sets come back when you switch back.
- The tracks have no sound, so previews show the waveform only.
- To start fresh, delete the `demo` folder inside the Rekordbox Companion folder (Mac: `~/Library/Application Support/Rekordbox Companion`, Windows: `%APPDATA%\Rekordbox Companion`). It is rebuilt the next time you use it.

Building something? `npm run sample-library -- --analysis` writes the same kind of library to a folder of your choice, at any size.

# Rekordbox Companion

Talk to your Rekordbox 6 or 7 library in Claude: search tracks in plain English, plan sets that stay in key and in tempo,
see what you played at past gigs, and tidy playlists, ratings and tags.

Install: `/plugin install rekordbox-companion --marketplace byw1/rekordbox-mcp`

Try: "Check my Rekordbox setup", "What mixes well after Bicep - Glue?" or "Build me a 90-minute warm-up and save it".

Needs Node 20 or newer, and a Rekordbox library on the same computer.

## What it runs and where data goes

- It starts one local MCP server, `server/index.mjs`, bundled from the TypeScript source at https://github.com/byw1/rekordbox-mcp. `server/sqlite3.wasm` is the official SQLite WebAssembly build.
- It reads your library from a private copy in memory. It changes the library only after you confirm a preview, only while Rekordbox is closed, and after a verified backup. Changes can be undone.
- Once a day it asks GitHub whether a newer version exists. Set `RBC_UPDATE_CHECK=false` to turn that off.
- When you ask it to import a playlist link from Spotify, Beatport or SoundCloud, it downloads that public page.
- Usage statistics are off unless you turn them on, and there is no server to send them to.

Privacy policy: https://github.com/byw1/rekordbox-mcp/blob/main/docs/privacy.md

Unofficial. Not affiliated with AlphaTheta or Pioneer DJ. MIT licence.

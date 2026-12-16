# Remote mode (design, not built yet)

**Goal:** let Claude on your phone or on claude.ai answer simple questions about your library
("what's my last gig?", "do I have anything like X?") while you're away from your DJ computer.

**Hard rule:** the library is never reachable from the public internet by default. Remote mode is off until you
turn it on, it can be turned off at any time, and it never exposes `master.db`, file paths or the ability to change anything.

## Why not just open a port

The obvious version (run the MCP server over HTTP on your computer and point claude.ai at it) means a port on
your home network that answers questions about your music. Even read-only, that leaks file paths, your play history
and gig dates to anyone who finds the URL. We won't ship that.

## The design: a published summary, not a live connection

```
 DJ computer                                   Cloud (yours)                        Claude (phone / web)
 ┌──────────────────────────┐   push, opt-in   ┌──────────────────────────┐  OAuth  ┌──────────────────┐
 │ Rekordbox Companion      │ ───────────────▶ │ Remote summary connector │ ◀────── │ custom connector │
 │ builds library-summary   │  signed, no      │ (read-only MCP, 5 tools) │         └──────────────────┘
 │ .json (no paths)         │  inbound ports   └──────────────────────────┘
 └──────────────────────────┘
```

1. **Opt-in.** A new setting, *Share a summary for Claude on my phone*, off by default, in both the Claude extension
   settings and the Stream Deck settings panel. Turning it on shows exactly what will be shared and a sample.
2. **Summary only.** Companion writes `library-summary.json`: per track an opaque id, title, artist, BPM, Camelot key,
   genre, energy, rating, My Tags and play count; playlists by name; saved sets; and the last 20 sessions.
   **Never** file paths, comments, the database, analysis files, or anything from the Rekordbox account.
   A *Preview what I share* tool shows the exact file.
3. **Push, don't listen.** The DJ computer uploads the summary outbound (HTTPS) when it changes, at most every
   10 minutes. Nothing on the DJ computer listens for connections, so there's nothing to find or attack at home.
4. **Your own storage.** The summary goes to a small remote MCP server that only you can reach. Two ways to host it:
   - **Self-host template** (first): a one-click Cloudflare Worker (or similar) template in this repo with a KV store,
     deployed to *your* account. You own the data; the project runs no servers.
   - **Hosted** (maybe later): only if there's demand, and only with a published privacy policy and deletion on request.
5. **Signed in, not secret URLs.** The remote server is added to Claude as a custom connector and uses OAuth, so only
   your Claude account can call it. The DJ computer authenticates its uploads with a device key created when you turn
   remote mode on; turning it off revokes the key and deletes the stored summary.
6. **Read-only tools.** `library_overview`, `search_tracks`, `play_history`, `saved_sets` and `suggest_next_tracks`,
   all computed from the summary. Building a set remotely saves a *request* that your DJ computer picks up and turns
   into a real saved set next time it's online; nothing writes to Rekordbox remotely.

## What it would need

| Piece | Work | Notes |
|---|---|---|
| Summary exporter in `@rbc/core` | small | Pure function over `Library`; unit-tested to contain no paths |
| Opt-in setting + preview in both apps | small | Off by default; plain-language explanation |
| Uploader with device key, backoff, offline queue | medium | Outbound HTTPS only |
| Remote MCP server (Streamable HTTP + OAuth) | medium | Reuses the DJ tool code against the summary |
| Self-host template + deploy guide | small | Cloudflare Workers + KV fits the free tier |
| Threat model and security review | small | Before anything ships |
| William's decisions | — | Self-host only, or also hosted? Which cloud for the template? |

## Explicitly out of scope

- Remote control of Rekordbox or writes to the library from outside the DJ computer.
- Tunnels (ngrok, Cloudflare Tunnel) into the DJ computer. Power users can do this themselves; we won't document it as a feature.
- Sharing with other people. A shareable post-gig card is a separate, deliberate export.

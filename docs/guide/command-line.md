# The command line

`rekordbox-companion` answers questions about your Rekordbox library in a terminal. No AI, no account, nothing sent anywhere.
It uses the same tools as the AI apps, works while Rekordbox is open, and only reads your library.

You need [Node.js](https://nodejs.org) 20 or newer. Install the command once:

```bash
npm install -g https://github.com/byw1/rekordbox-mcp/releases/latest/download/rekordbox-companion.tgz
```

If that address doesn't work, [run it from the source](ai-apps.md#run-it-from-the-source).

```console
$ rekordbox-companion search deep house 120-124 8A --limit 3
#  Track                                    BPM  Key  Length  Genre
1  Echo Unit - Bloom (Edit)               123.5  8A     6:15  Deep House
2  DJ Glass - Static Undertow (Club Mix)    121  8A     5:17  Deep House
3  Glass Ritual - Bloom Heat (Dub)        121.5  8A     6:15  Deep House

3 of 6 · 120–124 BPM · in 8A · genre Deep House
```

## Commands

| Command | What you get |
|---|---|
| `search <words>` | Plain-English search: genre, BPM range, key, rating, "never played", "added this year" |
| `track <name>` | BPM, key, cues, phrases and playlists of one track |
| `next [track]` | What mixes well after it, and why. Without a track: after the last one you played |
| `mix <track> <track>` | Where to start the mix, how long to blend, and how. Put each name in quotes |
| `set` | A planned set. Options: `--minutes 60`, `--genre house`, `--playlist "Warm up"`, `--venue club`, `--from <first track>`, `--save "Friday"` |
| `similar <track>` | Tracks that sound alike, from Rekordbox's own analysis |
| `playlists`, `playlist <name>` | Your playlist tree, or one playlist |
| `history [date or last]` | Your gigs, or what you played at one |
| `stats`, `health` | The shape of your library; duplicates and things to tidy |
| `check` | Is my library found and readable? |
| `libraries` | Every library and USB stick this computer can see |
| `setup <app>` | How to [add it to an AI app](ai-apps.md) |
| `tools`, `call <tool> '<json>'` | Every other read-only tool |

`set --save` writes a playlist file you can import into Rekordbox. It doesn't touch the library.

## Options

| Option | |
|---|---|
| `--library <path>` | Use this `rekordbox` folder, `master.db` or USB stick instead of the one found automatically |
| `--demo` | A [made-up library](demo.md), no Rekordbox needed |
| `--limit <n>` | How many results (for `set`, how many tracks) |
| `--json` | Machine-readable output |

## In scripts

`--json` prints the full reply, and errors go to stderr. The exit code is `0` when it worked, `1` when the library or track wasn't found, and `2` when the command was typed wrong.

```bash
# Every unplayed track over 125 BPM, as "artist - title"
rekordbox-companion call search_tracks '{"neverPlayed":true,"bpmMin":125,"limit":200}' |
  jq -r '.tracks[] | "\(.artist) - \(.title)"'
```

With no command and a pipe as input, it starts the MCP server. That's how AI apps launch it.

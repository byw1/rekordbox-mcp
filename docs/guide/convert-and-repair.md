# Convert, repair and enrich your library

Just ask Claude in your own words. Every change to your Rekordbox library is shown to you first, written only while Rekordbox is closed, backed up, and undoable.

These features are new. They pass our tests on made-up libraries, but few people have tried them with the real apps yet. Start with one playlist and check it.

## Find missing files

> *"Some of my tracks are missing. Find them and fix it."*

When you move or rename music, Rekordbox shows an exclamation mark. Claude searches your Music folder and the folders your library already uses, then points Rekordbox at the new place. Playlists, cues, beat grids and ratings stay as they were.

- A match on name and size is certain. A match on name alone is shown to you as a question first.
- An MP3 is never swapped for a WAV or FLAC of the same song: the beat grid and cues would no longer line up.
- If the music is on a drive, plug it in first. If it is in an unusual place, tell Claude which folder.

## Suggest cues

> *"Suggest cues for my new tracks playlist."*

Claude reads Rekordbox's phrase analysis and suggests cues at the intro, breakdown, drop and outro, on the first beat of each. It leaves tracks that already have cues alone, and never replaces a cue. Turn on phrase analysis in Rekordbox (Preferences → Analysis) for tracks that say they need it, and check a few by ear.

## Fill in missing tags

> *"Fill in missing years and labels."*

Claude can look tracks up on [MusicBrainz](https://musicbrainz.org), a free music encyclopedia. This is **off** until you say yes, because it sends the artist and title of each track to that website ([privacy](../privacy.md)). It only fills empty tags. It takes about two seconds a track, in groups of 15. Remixes and small releases are often not listed.

## Come from Serato, Traktor or Engine DJ

> *"Bring my Serato crates into Rekordbox."*

| From | Playlists | Cues and loops | Ratings |
|---|---|---|---|
| Serato | Crates and subcrates (not smart crates) | Yes, from the audio files | No |
| Traktor | Playlists and folders (not smartlists) | Yes | Yes |
| Engine DJ | Playlists | Yes | Yes |

The other app's library is only read. Playlists arrive in a new folder. Cues go only onto tracks that have none. Tracks Rekordbox does not have yet can go in a file that Rekordbox itself imports. Rekordbox makes its own beat grids, and cues that land a few milliseconds off a beat are moved onto it.

## Go to Serato, Traktor or Engine DJ

> *"Export my Friday playlist to Traktor."*

| To | What you get | What carries over |
|---|---|---|
| Traktor | A collection file to import in Traktor | Playlists, cues, loops, ratings, key, and the first tempo of the beat grid |
| Engine DJ | A file for Engine DJ Desktop's own rekordbox import | Playlists, cues, loops, beat grids |
| Serato | New crates in Serato's folder | Playlists. Cues only on request, see below |

Serato keeps cues inside the audio files, and this extension never changes your music. If you want your cues in Serato, ask for **copies**: Claude copies the MP3s to `Music/Rekordbox Companion` with the cues inside, and points the crates at the copies. Other file types go over without cues.

Streaming tracks stay behind: they only exist inside each app.

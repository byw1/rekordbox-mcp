# Recipes

Things to ask Claude, grouped by the moment you're in. You don't need exact wording: Claude picks the right tools. Tool names are in brackets for the curious ([full reference](../reference/tools.md)).

## Getting to know your library

- *"What's in my library?"* — a dashboard of genres, BPM range, hours of music and recent gigs (`library_overview`).
- *"How many unplayed tracks did I add this year, by genre?"* (`search_tracks`, or `query_library` for odd questions).
- *"Show me Glue."* — waveform phrases, hot cues, memory cues and which playlists it's in (`get_track`).

## Digging

- *"Show me my crates."* — fresh unplayed tracks, forgotten gems, peak-time weapons, warm-up selectors and genre × BPM clusters (`smart_crates`).
- *"Find tracks around 124–128 BPM in 8A or 9A that I rated 4 stars or more."* (`search_tracks`).
- *"Which favourites haven't I played in six months?"* (`gig_insights`).

## Planning a gig

1. *"Plan a 90-minute peak-time set that builds to 130 BPM. Skip anything I played at my last two gigs."* (`build_set`)
2. *"Swap track 6 for something with a vocal."* — drag to reorder in the panel, or just ask.
3. *"How should I mix these?"* — exact mix-out points, where to cue, bars to blend and a technique for each key change (`plan_transitions`).
4. *"Save it as Friday Basement."* — it appears on your Stream Deck's **Set Picker** (`saved_sets`).
5. *"Make it a playlist in Rekordbox too."* — previewed first, applied when Rekordbox is closed, undoable (`edit_library` → `apply_library_edit`).

Or use the **Plan a gig** prompt from Claude's prompt menu.

## During the gig

Say *"booth mode"* first: a dark, big-button panel and one-line answers you can read at a glance or hear (`companion_settings`).

Claude isn't needed on stage. Put **Next Up**, **Mix Pick**, **Set Progress** and **Set Timer** on your Stream Deck ([keys](streamdeck.md)). With auto-follow on, the keys move along as you play.

Stuck mid-set? *"What should I play after this?"* (`suggest_next_tracks`), or turn the **Mix Dial**.

## After the gig

- *"What did I play last night?"* (`play_history`)
- *"Review my last gig."* — energy shape, smoothest and roughest mixes, what you leaned on (`gig_insights`, or the **Review my last gig** prompt).
- *"Make me a set shaped like my last gig, but with different tracks."* (`build_set`)
- *"How have my sets changed since last spring?"* — tempo, energy, genres, set length and new music per month, with the shifts and milestones called out (`set_history`).

## Showing it off

![Four DJ Wrapped cards: hours on the decks, top tracks, key wheel and DJ personality](../img/dj-wrapped-cards.png)

- *"Make my DJ Wrapped. My DJ name is …"* — your year as seven images with a caption. Say *"for Stories"* to get tall ones (`dj_wrapped`).
- *"Make a page for my last gig. The recording is 1:32:10 long and it's at https://youtu.be/…"* — energy curve, tracklist and a link to the recording in one HTML file you can put on any website, plus an image (`share_set`).
- *"Give me YouTube chapters for that set, and hide track 7."* — also in Mixcloud and 1001Tracklists formats. Hidden tracks show as "ID - ID". Start times come from Rekordbox's history when it has them; otherwise they're estimates, so check a few first (`share_set`).
- *"Score my library."* — a number out of 100 and what to fix first. Tidy up, ask again, and you get a before-and-after image (`health_score`).

The images save as PNG from the page Claude makes. Nothing is uploaded: you choose what to post.

## Tidying up

- *"Tidy my library."* — duplicates (and which copy to keep), genre spelling variants, half/double-time BPMs, low bitrates, unanalysed tracks (`library_health`).
- *"Tag everything in that duplicates list 'Check copy' and colour it red."* — previewed, then applied (`edit_library`). Genre editing is on the [roadmap](../../ROADMAP.md).
- *"Undo that."* (`undo_library_edit`)

## Moving playlists around

- *"Export my Gigs folder as Rekordbox XML."* — safe even while Rekordbox is open (`export_rekordbox_xml`).
- *"Import the playlists from this rekordbox.xml."* — matched to tracks you already have, previewed first (`import_rekordbox_xml`).
- *"Import this Spotify playlist: https://open.spotify.com/playlist/…"* — also Beatport charts/playlists, SoundCloud sets, or a pasted tracklist or Exportify CSV. Matched to your library with remixes and edits told apart; what's missing comes with Beatport, Bandcamp and Traxsource search links; matches are saved as a set and can become a Rekordbox playlist (`import_playlist`).
- *"Put that set on my USB stick."* — copies the music and analysis and writes the CDJ library; shows a plan first, merges into sticks it wrote before, and won't overwrite a stick Rekordbox wrote unless you say so (backed up first) (`export_to_usb`).

## Got a recipe?

Look through the [recipe gallery](gallery.md), or [share yours](https://github.com/byw1/rekordbox-mcp/issues/new?template=recipe.yml).

## How it picks tracks

Every track gets an energy level from 1 to 10. If you tag energy yourself (a My Tag like "Peak time", or "Energy 7" in the comment, as Mixed In Key writes it), that wins; otherwise it's estimated from genre and BPM. Sets are planned with a beam search that follows an energy curve while keeping every mix harmonic and in tempo, and gives a bonus to transitions you've actually played before in your Rekordbox history.

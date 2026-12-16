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

## Tidying up

- *"Tidy my library."* — duplicates (and which copy to keep), genre spelling variants, half/double-time BPMs, low bitrates, unanalysed tracks (`library_health`).
- *"Tag everything in that duplicates list 'Check copy' and colour it red."* — previewed, then applied (`edit_library`). Genre editing is on the [roadmap](../../ROADMAP.md).
- *"Undo that."* (`undo_library_edit`)

## Moving playlists around

- *"Export my Gigs folder as Rekordbox XML."* — safe even while Rekordbox is open (`export_rekordbox_xml`).
- *"Import the playlists from this rekordbox.xml."* — matched to tracks you already have, previewed first (`import_rekordbox_xml`).

## Got a recipe?

Share it in [Discussions](https://github.com/byw1/rekordbox-mcp/discussions) or add it here in a pull request.

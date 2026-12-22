# Real-gear tests

Our automated tests read back everything Rekordbox Companion writes, but only the real Rekordbox app and a real player can prove it works for a DJ. This page is the checklist, and the results so far.

Three features stay **beta** until 3 different people confirm every test for them. You can help: each part takes about 10 minutes.

## Results

<!-- results:start -->
| Feature | What has to work | Confirmed by |
|---|---|---|
| Library editing (playlists, ratings, colours, comments, genres, My Tags) | Rekordbox opens the edited library and shows the new playlist, ratings and tags | ⬜ Untested |
| Library editing (playlists, ratings, colours, comments, genres, My Tags) | After undo, Rekordbox opens the library as it was before | ⬜ Untested |
| Cue editing (hot cues, memory cues, loops) | Rekordbox shows new hot cues, memory cues and loops in the right place | ⬜ Untested |
| Cue editing (hot cues, memory cues, loops) | A CDJ or XDJ shows the same cues after Rekordbox exports the track | ⬜ Untested |
| USB export for CDJs | A CDJ or XDJ loads and plays a stick written by export_to_usb, with playlists, waveforms, beat grid and cues | ⬜ Untested |
| USB export for CDJs | Rekordbox reads the same stick without errors | ⬜ Untested |
| Missing-file rescue | Rekordbox plays relinked tracks and shows their cues, beat grid and waveform | ⬜ Untested |
| Conversion to and from Serato, Traktor and Engine DJ | Playlists and cues from a real Serato, Traktor or Engine DJ library show up in Rekordbox in the right place | ⬜ Untested |
| Conversion to and from Serato, Traktor and Engine DJ | Serato shows the new crates, and cues in the MP3 copies are in the right place | ⬜ Untested |
| Conversion to and from Serato, Traktor and Engine DJ | Traktor imports the collection file with playlists, cues and beat grid | ⬜ Untested |
| Conversion to and from Serato, Traktor and Engine DJ | Engine DJ Desktop imports the file with playlists, cues and beat grids | ⬜ Untested |
<!-- results:end -->

[**Report your result**](https://github.com/byw1/rekordbox-mcp/issues/new?template=hardware_test.yml). Failures are as useful as passes.

## Before you start

1. In Rekordbox, make your own backup: **File → Library → Backup Library**.
2. Install Rekordbox Companion in Claude and check that **Read-only mode** is off in its settings.
3. Pick one track you know well that has a beat grid. Use an empty or spare USB stick for part C, **not your gig stick**.

If anything looks wrong at any point, close Rekordbox and tell Claude *"undo my last change"*. Your own backup is the second safety net.

## A. Library editing (needs Rekordbox)

1. Close Rekordbox. Tell Claude: *"Make a playlist called Companion Test with 5 house tracks, rate them 4 stars and tag them Test."* Look over the preview and press **Apply**.
2. Open Rekordbox. **Pass if** it opens with no warning, the playlist has the same 5 tracks in the same order, and they show 4 stars and the My Tag "Test".
3. Close Rekordbox. Tell Claude: *"Undo that."*
4. Open Rekordbox. **Pass if** the playlist is gone and the ratings and tags are back as they were.

## B. Cue editing (needs Rekordbox, then a CDJ or XDJ)

1. Close Rekordbox. Tell Claude: *"On [your track], put hot cue H at bar 17, a memory cue at bar 33, and an 8-beat loop on hot cue G at bar 49."* Press **Apply**. (If G or H is taken, use free letters.)
2. Open Rekordbox and load the track. **Pass if** all three are there, sit exactly on the first beat of those bars, and the loop is 8 beats long.
3. In Rekordbox, export the track to your spare stick as you normally would. Load it on the player. **Pass if** the player shows the same cues in the same places and they trigger cleanly.
4. Close Rekordbox and tell Claude *"undo that"*.

## C. USB export (needs a CDJ or XDJ)

1. Format the spare stick as FAT32 and plug it in. Tell Claude: *"Put Companion Test on my USB stick."* (Any playlist of 5 to 10 analysed tracks with cues will do.) Look over the plan and confirm.
2. Eject the stick and put it in the player. **Pass if** all of these are true:
   - the player lists the playlist, with the right titles, artists, BPM and keys
   - tracks load and play to the end
   - the waveform, beat grid and hot cues show up, and Sync or Quantize lands on the beat
3. Plug the stick back into your computer and open Rekordbox. **Pass if** the stick appears under Devices with its playlist and no error.

Artwork is not written yet, so blank covers are expected.

## What to report

Use the [report form](https://github.com/byw1/rekordbox-mcp/issues/new?template=hardware_test.yml): your Rekordbox version, computer, player model, and pass or fail for each part. A photo of the player's screen helps a lot when something fails.

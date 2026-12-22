# Store listings: ready to submit

Everything needed to list Rekordbox Companion in Claude's plugin directory and the Elgato Marketplace. Every other channel is in the [publishing guide](../publishing.md).
Submit only after a tagged release has been tested on a real Rekordbox library (Mac and Windows).

**Step-by-step clicks and copy-paste form answers: [SUBMIT.md](SUBMIT.md).**

## Claude's plugin directory

The directory no longer accepts desktop extensions (`.mcpb`), so the local server is submitted as a plugin. Steps: [publishing guide](../publishing.md#claudes-plugin-directory-once-about-10-minutes).

## Elgato Marketplace (Maker Console)

Submit at <https://maker.elgato.com/>: create the organisation, sign the Maker Agreement, then *New product → Stream Deck plugin* and upload the `.streamDeckPlugin` from the release.

- [x] `.streamDeckPlugin` packed and validated by the Stream Deck CLI in CI
- [x] Manifest: unique UUID `com.byw1.rekordbox-companion`, name, description, author, URL
- [x] SDKVersion 3, minimum Stream Deck 7.1 (Elgato requires 6.9+ and SDK 3+ for new plugins)
- [x] Marketplace icon 500×500: [`icon-500.png`](icon-500.png)
- [x] Action list icons are monochrome SVG; key images 144px SVG; `streamdeck validate` passes
- [x] Gallery images 1920×960: [`gallery-1.png`](gallery-1.png), [`gallery-2.png`](gallery-2.png), [`gallery-3.png`](gallery-3.png)
- [x] DRM compatible, required for new plugins since January 2026: SDKVersion 3, Stream Deck 6.9 or newer and `@elgato/streamdeck` 2 or newer ([Elgato's rules](https://docs.elgato.com/sdk/plugins/distribution))
- [ ] Tested on a real Stream Deck on macOS and Windows

**Name:** Rekordbox Companion
**Category:** Music / Audio
**Tagline:** Your next track, on a key.
**Description:**
See what you just played, what mixes next, and step through sets you planned with Claude, right on your Stream Deck.
Eleven keys: Last Played, Track Clock, Ask Claude, Next Up, Step Back, Set Progress, Mix Pick (energy up/down, same key, key boost), Key Wheel, Set Timer, Session Stats and Set Picker, coloured by Camelot key so compatible tracks look alike at a glance.
On Stream Deck +, four dials scroll mix picks, step through your set, show its energy curve and find tracks by BPM on the touch strip.
Auto-follow moves your set along as you play it.
No set planned? Next Up suggests the best harmonic mix after whatever you just played.
Reads your Rekordbox 6/7 library and never changes it. Everything stays on your computer.
Unofficial; not affiliated with AlphaTheta or Pioneer DJ.

## Trademark note

Use "for Rekordbox" phrasing and the unofficial disclaimer everywhere. Don't use Pioneer DJ or AlphaTheta logos.

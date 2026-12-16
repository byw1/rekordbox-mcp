# Store listings: ready to submit

Everything needed to list Rekordbox Companion in Claude's extension directory and the Elgato Marketplace.
Submit only after a tagged release has been tested on a real Rekordbox library (Mac and Windows).

**Step-by-step clicks and copy-paste form answers: [SUBMIT.md](SUBMIT.md).**

## Claude desktop extension directory

Submit via the **desktop extension submission form** linked from Anthropic's desktop extensions page
(<https://www.anthropic.com/engineering/desktop-extensions>). Plugins and remote connectors use the developer portal instead; this is a local extension, so use the form.

- [x] `.mcpb` with a valid manifest (`packages/mcp/manifest.json`, manifest_version 0.3), built by CI on every tag
- [x] Icon 512×512 (`packages/mcp/assets/icon.png`)
- [x] Every tool has a title, description and annotations: reading tools are `readOnlyHint: true`; the one tool that writes to Rekordbox (`apply_library_edit`) is `destructiveHint: true`, runs only after a previewed plan, only while Rekordbox is closed, with a verified backup and undo
- [x] Works with no configuration (library found automatically); one optional setting
- [x] Clear failure messages and a `check_setup` tool for first run
- [x] Privacy: all local, nothing uploaded (state in the form)
- [x] Support link (GitHub issues) and homepage
- [ ] Tested in the current Claude desktop app on macOS and Windows with a real Rekordbox 7 library
- [x] Privacy policy: [`docs/privacy.md`](../privacy.md)

**Short description:** Let Claude search your Rekordbox library, plan sets that mix, and safely tidy playlists and tags with preview, backup and undo.

**Example prompts:** "Check my Rekordbox setup." · "What mixes well after Bicep – Glue?" · "What did I play at my last gig?" · "Build me a 12-track warm-up from my House playlist that ends around 126 BPM, and save it."

## Elgato Marketplace (Maker Console)

Submit at <https://maker.elgato.com/>: create the organisation, sign the Maker Agreement, then *New product → Stream Deck plugin* and upload the `.streamDeckPlugin` from the release.

- [x] `.streamDeckPlugin` packed and validated by the Stream Deck CLI in CI
- [x] Manifest: unique UUID `com.byw1.rekordbox-companion`, name, description, author, URL
- [x] SDKVersion 3, minimum Stream Deck 7.1 (Elgato requires 6.9+ and SDK 3+ for new plugins)
- [x] Marketplace icon 500×500: [`icon-500.png`](icon-500.png)
- [x] Action list icons are monochrome SVG; key images 144px SVG; `streamdeck validate` passes
- [x] Gallery images 1920×960: [`gallery-1.png`](gallery-1.png), [`gallery-2.png`](gallery-2.png), [`gallery-3.png`](gallery-3.png)
- [ ] Confirm the DRM-compatibility requirement in Maker Console's current guidelines (the plugin has no native code, so it should pass)
- [ ] Tested on a real Stream Deck on macOS and Windows

**Name:** Rekordbox Companion
**Category:** Music / Audio
**Tagline:** Your next track, on a key.
**Description:**
See what you just played, what mixes next, and step through sets you planned with Claude, right on your Stream Deck.
Nine keys: Last Played, Next Up, Step Back, Set Progress, Mix Pick (energy up/down, same key, key boost), Key Wheel, Set Timer, Session Stats and Set Picker, coloured by Camelot key so compatible tracks look alike at a glance.
On Stream Deck +, three dials scroll mix picks, step through your set and find tracks by BPM on the touch strip.
Auto-follow moves your set along as you play it.
No set planned? Next Up suggests the best harmonic mix after whatever you just played.
Reads your Rekordbox 6/7 library and never changes it. Everything stays on your computer.
Unofficial; not affiliated with AlphaTheta or Pioneer DJ.

## Trademark note

Use "for Rekordbox" phrasing and the unofficial disclaimer everywhere. Don't use Pioneer DJ or AlphaTheta logos.

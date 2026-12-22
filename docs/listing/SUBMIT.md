# Submission packet

Everything below is prepared; nothing has been submitted. Both stores need William's own accounts, so these are the
clicks to make once a release has been tested. Copy-paste answers are in the boxes.

## Before you submit

- [ ] Mac: install both files on a Mac with Rekordbox 7, run *"Check my Rekordbox setup"*, build a set, see it on the Stream Deck.
- [ ] Windows: the same on a Windows 10/11 PC (see [windows.md](../windows.md)).
- [ ] One previewed edit → apply → undo on a **copy** of a real library.
- [ ] Record the demo (or use the scripted GIFs in `docs/demo/`).

## Claude's plugin directory

See the [publishing guide](../publishing.md#claudes-plugin-directory-once-about-10-minutes).

## Elgato Marketplace

Where: <https://maker.elgato.com/>

1. Sign in with an Elgato account → **Create organisation** (name: *byw1* or your label) → accept the **Maker Agreement**.
2. **Products → New product → Stream Deck plugin.**
3. Upload `com.byw1.rekordbox-companion.streamDeckPlugin` from the release. Maker Console reads the UUID
   `com.byw1.rekordbox-companion` from it; that UUID can never change after the first upload.
4. Fill in the listing:

| Field | Answer |
|---|---|
| Name | Rekordbox Companion |
| Tagline | Your next track, on a key. |
| Category | Music / Audio |
| Price | Free |
| Icon | [`icon-500.png`](icon-500.png) |
| Gallery | [`gallery-1.png`](gallery-1.png), [`gallery-2.png`](gallery-2.png), [`gallery-3.png`](gallery-3.png) (1920×960) |
| Video (optional) | `docs/demo/streamdeck.mp4` |
| Supported devices | Stream Deck, Stream Deck XL, Mini, Neo, Stream Deck + (dials) |
| Platforms | macOS 12+, Windows 10+ |
| Languages | English, Spanish, German, Japanese |
| Support URL | https://github.com/byw1/rekordbox-mcp/issues |
| Privacy URL | https://github.com/byw1/rekordbox-mcp/blob/main/docs/privacy.md |

Description: copy the **Description** block from [README.md](README.md#elgato-marketplace-maker-console).

5. **Submit for review.** Elgato reviews in about a week. Typical rejections: missing privacy URL, key images
   that aren't legible at 72px, or trademarked logos. None apply here.

## After approval

- Add the store badges to `README.md` and `docs/index.html`.
- Point the download page's buttons at the store listings, keeping the GitHub links as a fallback.

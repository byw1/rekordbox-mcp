# Submission packet

Everything below is prepared; nothing has been submitted. Both stores need William's own accounts, so these are the
clicks to make once a release has been tested. Copy-paste answers are in the boxes.

## Before you submit

- [ ] Tag a release (`v0.x.0`) and let CI attach `Rekordbox-Companion.mcpb` and `com.byw1.rekordbox-companion.streamDeckPlugin`.
- [ ] Mac: install both files on a Mac with Rekordbox 7, run *"Check my Rekordbox setup"*, build a set, see it on the Stream Deck.
- [ ] Windows: the same on a Windows 10/11 PC (see [windows.md](../windows.md)).
- [ ] One previewed edit → apply → undo on a **copy** of a real library.
- [ ] GitHub Pages is live, so the download page and privacy policy have public URLs.
- [ ] Record the demo (or use the scripted GIFs in `docs/demo/`).

## 1. Claude desktop extension directory

Where: Anthropic's **desktop extension submission form**, linked from
<https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop>
(local extensions use this form; the developer portal is for remote connectors and plugins).

| Field | Answer |
|---|---|
| Extension name | Rekordbox Companion |
| Extension file | `Rekordbox-Companion.mcpb` from the tagged release |
| Repository | https://github.com/byw1/rekordbox-mcp |
| Homepage | https://byw1.github.io/rekordbox-mcp/ (after Pages is on) |
| Support | https://github.com/byw1/rekordbox-mcp/issues |
| Privacy policy | https://github.com/byw1/rekordbox-mcp/blob/main/docs/privacy.md |
| Licence | MIT |
| Platforms | macOS, Windows |
| Category | Music / Creative tools |
| Icon | `packages/mcp/assets/icon.png` (512×512) |
| Screenshots | `docs/img/panel-overview-dark.png`, `panel-set-dark.png`, `panel-track-dark.png`, `panel-setup-dark.png` |

**One-line description**
> Let Claude search your Rekordbox library, plan sets that mix, and safely tidy playlists and tags with preview, backup and undo.

**What does it access?**
> Only the Rekordbox library on the user's own computer (`master.db` and Rekordbox's analysis files). It reads a private
> in-memory copy. It changes the library only when the user confirms a previewed change, only while Rekordbox is closed,
> after a verified backup, and every change can be undone. It makes no network requests apart from an optional, anonymous
> check for a newer version on GitHub (which the user can turn off).

**How do tools that modify data work?**
> `edit_library` only builds a preview. `apply_library_edit` (annotated `destructiveHint: true`) writes a previewed plan,
> refuses if Rekordbox is running or the library changed since the preview, writes a verified backup first and swaps the
> file atomically. `undo_library_edit` restores the backup. Every other tool is read-only.

**Test instructions for reviewers**
> No Rekordbox account is needed. Install the .mcpb on a Mac or Windows PC with Rekordbox 6 or 7 opened at least once.
> Without Rekordbox, clone the repo, run `npm ci && npm run build`, and set the extension's "Rekordbox library folder"
> to `packages/core/test/fixtures/small` (an encrypted sample library). Try: "Check my Rekordbox setup",
> "What's in my library?", "Build me a 30-minute warm-up and save it".

**Trademark**
> Unofficial; not affiliated with AlphaTheta or Pioneer DJ. "Rekordbox" is used descriptively ("for Rekordbox").

## 2. Elgato Marketplace (Maker Console)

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

## 3. After approval

- Add the store badges to `README.md` and `docs/index.html`.
- Point the download page's buttons at the store listings, keeping the GitHub links as a fallback.

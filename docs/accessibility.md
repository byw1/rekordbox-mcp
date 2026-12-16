# Accessibility

What we check, so it stays true as features are added.

## Claude panel

- Every view starts with a heading; moving between views inside the panel moves focus to it and announces it
  through a polite live region.
- Everything clickable works from the keyboard: track rows, set tracks, gig rows and crates take **Enter** or **Space**.
  In a set, **Alt + ↑ / ↓** moves the focused track; the ↑ ↓ buttons are labelled with the track name and stay
  visible on focus.
- Charts and waveforms have text alternatives (`role="img"` with a summary); decorative bars and icons are hidden from screen readers.
- Status is never colour-only: setup checks have a spoken status word, star ratings read as "4 of 5 stars",
  key chips always show the Camelot code as text.
- Fallback colours meet WCAG AA (4.5:1) in light and dark themes; the host's own theme colours win when provided.
- Visible focus rings, `prefers-reduced-motion` and Windows high-contrast (`forced-colors`) are respected.
- Translations set the document language so screen readers pronounce text correctly.

## Stream Deck

- Key chip colours are light enough that the dark key code on them reaches 4.5:1 on every Camelot colour
  (tested in `packages/streamdeck/test/i18n.test.ts`); dimmed "nothing to show" text is 5:1 on the key background.
- Key faces never rely on colour alone: BPM, key code and title are always text.
- The settings panel uses real `<label>`s for every control, describes checkboxes, and announces connection status.

## Known gaps

- Drag-and-drop reordering has no screen-reader announcements during the drag (keyboard reordering does).
- Stream Deck hardware itself has no screen-reader support; the settings panel and Claude are the accessible paths.

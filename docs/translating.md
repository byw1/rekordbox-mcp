# Translations

Rekordbox Companion speaks **English, Spanish, German, Japanese** everywhere, and **Portuguese** in Claude
(the Stream Deck app has no Portuguese, so keys fall back to English there).

| What | Language comes from | File |
|---|---|---|
| Claude panel (in-chat views) | Claude's language (host locale) | `packages/mcp/ui/i18n.ts` |
| Stream Deck key and dial text | Stream Deck app language | `packages/streamdeck/src/i18n.ts` |
| Stream Deck action names and tooltips | Stream Deck app language | `packages/streamdeck/com.byw1.rekordbox-companion.sdPlugin/<lang>.json` |
| Stream Deck settings panel | Stream Deck app language | `I18N` block in `…sdPlugin/ui/settings.html` |

Claude writes its own answers in your language, so tool output (reasons, mixing tips, setup checklist lines) stays
English inside the panel for now. Translating those is a good next step.

## Adding or fixing a language

1. Copy the `en` block in each file above and translate the values. Keep every `{placeholder}` exactly.
2. Key faces are 144 px wide: keep labels to about 15 characters (Japanese characters count double).
3. Stream Deck supports `de`, `en`, `es`, `fr`, `ja`, `ko`, `zh_CN` and `zh_TW` only.
4. Run `npm test`. Tests fail if a string is missing, a placeholder is dropped or a key label is too wide.
5. Ask a DJ who speaks the language to read it: DJ slang matters more than dictionary accuracy
   (Spanish DJs say *pinchar*, Germans keep *Track*, *Cue* and *Loop* in English).

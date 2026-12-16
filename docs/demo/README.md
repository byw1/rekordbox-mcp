# Demo media

`claude-panel.gif/.mp4` and `streamdeck.gif/.mp4` are rendered by `npm run demo` (after `npm run build`) from the
encrypted sample library in `packages/core/test/fixtures/small`. Every frame is drawn by the real panel and the real
Stream Deck key renderer, so the demos stay honest and can be regenerated after any UI change. No real music library is used.

Needs Google Chrome (or `CHROME=/path/to/chromium`) and `ffmpeg`.

For a store listing, a real screen recording of Claude Desktop and a physical Stream Deck will still look better.
Suggested 45-second script: install the .mcpb → "Check my Rekordbox setup" → "Build me a 60-minute warm-up and save it" →
keys on the deck change → play the next track in Rekordbox → keys follow.

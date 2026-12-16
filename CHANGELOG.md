# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

- Stream Deck: Track Clock key and "On Air" countdown on Last Played, with amber and flashing red mix cues; Ask Claude key with prompt presets; Set Timeline dial for Stream Deck +; instant updates when Rekordbox writes its history; MIDI bridge groundwork; layout and profile guide in docs/streamdeck.md.
- Quality and reliability: golden tests on four Rekordbox library layouts (6.x to 7.3 shapes); fuzzing of every parser (fixed 10 crash and robustness bugs it found); 20k-track performance benchmarks gated in CI (text search about 8x faster); crash-safe write journal with automatic recovery and a `repair_library` tool; redacted diagnostics reports for bug reports; opt-in anonymous usage statistics, off by default and kept on the computer until a statistics server exists.
- DJ superpowers: routes to a requested track and a transition path finder, teach-me explanations for mixes, venue profiles for set planning, gig prep with a printable set sheet, USB stick reader and export checker (laptop vs USB), Deep cuts crate digger, My Tag suggestions, duplicate merge that keeps cues and history, post-gig recap with a shareable card, and waveform previews with audio clips in the panel.
- Reach and polish: Claude panel in Spanish, German, Japanese and Portuguese; Stream Deck keys, dials, settings and action names in Spanish, German and Japanese; accessibility pass (keyboard, screen readers, contrast); optional daily update check in both apps; Windows guide; scripted demo GIFs and videos; store submission packet; remote-mode design; community setup guide.

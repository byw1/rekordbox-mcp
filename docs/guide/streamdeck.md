# Stream Deck keys and dials

Install `com.byw1.rekordbox-companion.streamDeckPlugin`, then drag keys from the **Rekordbox Companion** category onto your deck.

| Key | Shows | Tap | Hold |
|---|---|---|---|
| **Last Played** | Last track in your Rekordbox history, BPM and key. While it's playing it switches to **On Air** with a countdown | Refresh | |
| **Next Up** | Next track of the set you saved in Claude, or the best mix after your last track | Move forward | |
| **Step Back** | The track you're on in the set | Go back one | |
| **Set Progress** | Set name, track 3/12, minutes left | Refresh | Restart the set |
| **Mix Pick** | Best next track by intent: best match, energy up, energy down, same key or key boost; optionally only from one playlist | Next pick | Switch mode |
| **Key Wheel** | Camelot wheel lit up around the key you just played | Refresh | |
| **Set Timer** | Stopwatch for your set, plus minutes of set left | Start / pause | Reset |
| **Session Stats** | Tonight's tracks played, BPM journey and % of mixes in key | Flip view | |
| **Set Picker** | Sets you saved from Claude | Next set | Load it |
| **Track Clock** | Time left on the track on air; amber when a mix is coming up, flashing red when it's due | Refresh | Re-sync ("I just started this track") |
| **Ask Claude** | One press opens Claude with your favourite prompt, filled in with what you're playing | Ask | |
| **Plugin Key** | A key from a [community plugin](plugins.md) you turned on | Up to the plugin | Up to the plugin |

| Dial (Stream Deck +) | Turn | Push | Touch |
|---|---|---|---|
| **Mix Dial** | Scroll picks for the track you just played | Change mode | Back to top |
| **Set Dial** | Step through your set | Sync to what you last played | Long-touch: restart |
| **BPM Finder** | Change BPM, see matching tracks | Only tracks in key | Next result (long-touch: reset) |
| **Set Timeline** | Your whole set as energy bars; move the cursor | Jump the set to the cursor | Back to now |

**Auto-follow:** when you play the next track of your active set in Rekordbox, every key moves along by itself. Turn it off in any key's settings.

**Colours:** keys are tinted by Camelot key, so compatible keys look alike at a glance.

## Settings

Select any Rekordbox Companion key to see its settings panel:

- **Library connected ✓** or a plain-English fix, with **Check again**.
- **Mix Pick / Mix Dial:** default mode and an optional playlist to pick from.
- **Auto-follow** on or off.
- **Library location (advanced):** only if your library is somewhere unusual.

## How sets get onto the deck

Ask Claude to *build a set and save it*. Saved sets are small JSON files in the Rekordbox Companion folder; the **Set Picker** key lists them and **Next Up / Step Back / Set Progress / Set Dial** follow the active one.

## For contributors: adding a key

1. Add a class in `packages/streamdeck/src/actions.ts` (extend `CompanionAction` for keys or `DialBase` for dials) and register it in `registerAll()`.
2. Add the action to `packages/streamdeck/com.byw1.rekordbox-companion.sdPlugin/manifest.json` with a UUID under `com.byw1.rekordbox-companion.`.
3. Add `imgs/actions/<name>/icon.svg` and `key.svg`.
4. Draw the face with `renderKey()` / `renderStrip()` from `src/render.ts`.
5. Test it with the fake Stream Deck in `packages/streamdeck/test/plugin.test.ts`.

See also the [Plugin API RFC](../rfcs/0001-plugin-api.md) for community keys without forking.

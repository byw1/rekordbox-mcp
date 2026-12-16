# Stream Deck guide

Everything the Rekordbox Companion plugin can do on a Stream Deck, suggested layouts, and notes for contributors.

<p align="center"><img src="img/streamdeck-v0.3-keys.png" width="720" alt="Track Clock going from green to amber to flashing red, an Ask Claude key and the Set Timeline touch strip"></p>

## Suggested layouts

Drag the keys from the **Rekordbox Companion** category in the Stream Deck app. These layouts are a good place to start.

### Stream Deck (15 keys, 5 × 3)

| | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|
| **Top** | Last Played | Track Clock | Next Up | Mix Pick (Best) | Mix Pick (Energy up) |
| **Middle** | Key Wheel | Set Progress | Step Back | Mix Pick (Same key) | Mix Pick (Energy down) |
| **Bottom** | Set Timer | Session Stats | Set Picker | Ask Claude (Next 3) | Ask Claude (Lift it) |

Mix Pick and Ask Claude keys can be placed several times with different settings, so one key can find an energy lift and the one next to it a same-key mix.

### Stream Deck Mini / Neo (6–8 keys)

Last Played, Track Clock, Next Up, Mix Pick, Key Wheel, Ask Claude (and Set Progress, Step Back on a Neo).

### Stream Deck XL (32 keys)

The 15-key layout in the top three rows, plus a fourth row of extra Mix Pick keys each limited to one playlist (Warm up, Peak time, Closing…).

### Stream Deck + (8 keys, 4 dials)

| Keys | | | |
|---|---|---|---|
| Last Played | Track Clock | Next Up | Ask Claude |
| Mix Pick | Key Wheel | Set Progress | Session Stats |

| Dials | Mix Dial | Set Timeline | Set Dial | BPM Finder |
|---|---|---|---|---|

## Ready-made profiles

Stream Deck plugins can bundle a profile so every key lands in place with one click. Elgato's docs only describe one way to make that file: lay out the keys in the Stream Deck app, then export the profile. The file format itself is not published, so the project does not generate it by script, because a broken profile could stop the plugin installing.

To add one (any contributor with a Stream Deck can do this):

1. Install the plugin and lay out one of the suggested layouts above on a fresh profile named `Rekordbox Companion`.
2. In Stream Deck preferences, open **Profiles**, right-click the profile, choose **Export** and save it.
3. Put the file in `packages/streamdeck/com.byw1.rekordbox-companion.sdPlugin/profiles/`, named after the device, e.g. `Rekordbox Companion (Stream Deck).streamDeckProfile`.
4. Register it in `manifest.json`:

   ```json
   "Profiles": [
     { "Name": "profiles/Rekordbox Companion (Stream Deck)", "DeviceType": 0, "Readonly": false, "DontAutoSwitchWhenInstalled": true }
   ]
   ```

   `Name` is the path without the extension. Device types: 0 Stream Deck, 1 Mini, 2 XL, 7 Stream Deck +, 9 Neo.

The build checks that every profile in that folder is registered, and that every registered profile exists, so a missing step fails CI instead of the install.

## Now playing and mix cues

Rekordbox has no public "now playing" feed. It does write each track to its history once the track has played for its **Playback time** setting (30 seconds by default). The plugin watches the library folder, so it sees that history entry the moment Rekordbox writes it, and polls every 3 seconds as a fallback.

From the history time, minus the playback-time delay, the plugin estimates when the track started and counts down to its end:

- **Green**: playing.
- **Amber** (default: 60 s left): start thinking about the next track.
- **Flashing red** (default: 20 s left): mix now.

Change the thresholds, the history delay and flashing in any key's settings under **Mix cues**. The estimate is only as good as the delay setting, and loops, pauses or pitch changes throw it off. **Hold the Track Clock key** when you start a track to sync it exactly.

Stream Deck has no haptics API, so cues are visual only.

## Ask Claude keys

Each Ask Claude key opens a new chat in the Claude app with a prompt filled in, ready to send. Pick a preset or write your own. Fill-ins:

| Fill-in | Becomes |
|---|---|
| `{track}` | "Title" by Artist of the track you last played |
| `{title}`, `{artist}` | Just the title or artist |
| `{bpm}`, `{key}` | Its BPM and Camelot key |
| `{next}` | The next track in your set, or the top mix pick |
| `{set}`, `{setpos}`, `{left}` | Active set name, "track 4 of 12", minutes left |

The key uses Claude's `claude://claude.ai/new?q=…` link, so the Claude desktop app opens even if it was closed. Choose **Claude in my browser** in the key's settings to use claude.ai instead. The plugin itself sends nothing anywhere. With the Rekordbox Companion extension installed in Claude, Claude can look up the tracks in your library to answer.

## MIDI bridge (groundwork)

The plugin publishes a small set of events (`packages/streamdeck/src/midi.ts`):

| Event | When |
|---|---|
| `track-started` | A new track appears in your Rekordbox history |
| `phase` | The mix cue changes: playing, soon, due |
| `set-position` | Your active set moves |

`eventToMidi` turns them into MIDI with this default mapping (channel 16, which most DJ gear leaves free):

| Message | Meaning |
|---|---|
| Note 60 on/off | A new track started |
| CC 20 | Mix cue: 0 playing, 64 soon, 127 due |
| CC 21 | Set progress, 0–127 |
| CC 22 | BPM − 60 |
| CC 23 | Camelot key: 1A–12A = 1–12, 1B–12B = 13–24 |

Out of the box the bridge sends to `NullMidiOutput`, which drops everything: Node has no built-in MIDI, and native MIDI modules need separate builds for each platform, which the plugin avoids so it installs everywhere. To try it with real hardware, implement `MidiOutput` (two methods, `send(bytes)` and `close()`) on top of a MIDI library and pass it to `new MidiBridge(output)` in `companion.ts`. Good next steps for a contributor:

- A virtual MIDI port so lighting software (e.g. SoundSwitch, QLC+) can react to mix cues.
- A settings panel for channel and CC numbers.
- Listening for MIDI from a controller to press Stream Deck actions.

## Contributing

- Code: `packages/streamdeck/src`. `companion.ts` holds shared state, `actions.ts` every key and dial, `render.ts` draws faces as SVG, `live.ts` is the now-playing clock, `ask.ts` the Ask Claude prompts.
- Key and action-list icons come from `scripts/make_icons.py` (`npm run icons`).
- `npm test` runs the built plugin against a fake Stream Deck app, so most changes can be tested without hardware.

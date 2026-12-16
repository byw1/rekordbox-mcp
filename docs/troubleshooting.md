# Troubleshooting

**Start here:** ask Claude *"Check my Rekordbox setup."* It runs a checklist and tells you what to fix in plain words.
On Stream Deck, select any Rekordbox Companion key: the settings panel shows the same status, and **Check again** retries.

| What you see | What it means | What to do |
|---|---|---|
| **Plug in drive** / "your library is on a drive called … that isn't connected" | Your Rekordbox library lives on an external drive that is unplugged. | Plug the drive in, wait for it to appear in Finder / Explorer, ask again. |
| **Open Rekordbox** / "Rekordbox is installed, but it hasn't created a library yet" | Rekordbox has never been opened, or its collection is brand new. | Open Rekordbox once and let it finish starting. Add a track if your collection is empty. |
| **No Rekordbox** / "Rekordbox doesn't seem to be installed" | No Rekordbox app or library found in the usual places. | Install Rekordbox 6 or 7 from rekordbox.com, or set the library location (below). |
| **Needs RB 6/7** / "This looks like a Rekordbox 5 library" | Rekordbox 5 uses an older format. | Update to Rekordbox 6 or 7. It converts your library the first time it opens. |
| **No access** / "Your Mac blocked access" | macOS privacy settings stopped Claude or Stream Deck reading the library. | System Settings → Privacy & Security → Files and Folders (or Full Disk Access): allow Claude and Stream Deck. For an external drive, allow "Removable Volumes". |
| **No access** / "Windows blocked access" | Usually antivirus, or a different Windows user. | Use the same Windows account that runs Rekordbox; allow Claude and Stream Deck in your antivirus. |
| **Retrying…** / "Rekordbox was saving the library at that exact moment" | Normal while Rekordbox writes. | Nothing. It retries by itself within seconds. |
| **Update needed** / "can't unlock this library" | A new Rekordbox version may have changed how the library is stored. | [Open an issue](https://github.com/byw1/rekordbox-mcp/issues/new) with your Rekordbox version. |

## Setting the library location by hand

Only needed if your library is somewhere unusual. Point it at the folder that contains `master.db`:

- **Claude:** Settings → Extensions → Rekordbox Companion → *Rekordbox library folder*.
- **Stream Deck:** select a Rekordbox Companion key → *Library location (advanced)* → paste the folder → **Save**.

Usual locations:

| | Folder |
|---|---|
| Mac | `~/Library/Pioneer/rekordbox` (in Finder: Go → Go to Folder…, paste it) |
| Windows | `%APPDATA%\Pioneer\rekordbox` (paste into the Explorer address bar) |

If you moved your library to an external drive in Rekordbox's preferences, it's found automatically while the drive is connected.

## Installing

- **Double-clicking the `.mcpb` file does nothing.** Update the Claude desktop app, then Claude → Settings → Extensions → Advanced settings → *Install Extension…* and pick the file.
- **Stream Deck says the plugin needs a newer version.** Update the Stream Deck app (7.1 or later).
- **Windows warns about the download.** The files are not code-signed yet; choose *Keep*. They're built in public by GitHub Actions from this repository.

## Reporting a problem

[Open an issue](https://github.com/byw1/rekordbox-mcp/issues/new) and paste what *"Check my Rekordbox setup"* shows. It includes file paths and counts, never track names or audio.

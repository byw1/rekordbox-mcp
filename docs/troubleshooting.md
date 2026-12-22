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

## Every problem comes with a button

When something goes wrong, the panel says what happened in plain words and offers a button that fixes it or checks again: **I closed Rekordbox, apply now**, **It's plugged in, check again**, **Choose another library**, **Try again**. Nothing is ever changed until you press **Apply**.

## More than one library, or a USB stick

Ask Claude *"switch library"*. The panel lists every library this computer can see: the one on this computer, libraries on external drives, and USB sticks exported for CDJs. Tap **Use this** to switch (Claude and the Stream Deck both remember it), **Browse stick** to look at a USB export, or **Find it automatically** to go back.

No Rekordbox on this computer? Say *"use the demo library"* to [try everything on made-up tracks](guide/demo.md).

## Setting the library location by hand

Only needed if your library is somewhere unusual. Point it at the folder that contains `master.db`:

- **Claude:** Settings → Extensions → Rekordbox Companion → *Rekordbox library folder*.
- **Stream Deck:** select a Rekordbox Companion key → *Library location (advanced)* → paste the folder → **Save**.

Usual locations:

| | Folder |
|---|---|
| Mac | `~/Library/Pioneer/rekordbox` (in Finder: Go → Go to Folder…, paste it) |
| Windows | `%APPDATA%\Pioneer\rekordbox` (paste into the Explorer address bar) |

On Linux, see the [Linux guide](guide/linux.md).

If you moved your library to an external drive in Rekordbox's preferences, it's found automatically while the drive is connected.

## Installing

- **Double-clicking the `.mcpb` file does nothing.** Update the Claude desktop app, then Claude → Settings → Extensions → Advanced settings → *Install Extension…* and pick the file.
- **Stream Deck says the plugin needs a newer version.** Update the Stream Deck app (7.1 or later).
- **Your browser warns about the download.** Browsers flag file types they rarely see. Choose *Keep*. Every release lists SHA-256 checksums and GitHub build provenance, so you can check the file came from this repository ([how](signing.md)).

## Reporting a problem

Ask Claude to *"create a diagnostics report"*. It saves a file with versions, setup checks and recent errors (no track, playlist or file names; see [privacy](privacy.md)) and gives you a link to [open an issue](https://github.com/byw1/rekordbox-mcp/issues/new). Drag the file into the issue.

## Rekordbox says the library is damaged, or the computer crashed during a change

Ask Claude to *"check my library files"*. Rekordbox Companion keeps a journal of every change while it writes, so after a crash, power cut or full disk it either finishes the change or puts the library back exactly as it was the next time it starts. The check also tests the library's integrity seal and structure and lists the backups it keeps (one before every change). If something is damaged, Claude can restore a backup for you; your current files are backed up first, so that can be reverted too. Close Rekordbox before repairing.

## "Read-only mode is on"

Changes to your library are switched off. To allow them, open Claude → Settings → Extensions → Rekordbox Companion, turn off **Read-only mode** (or remove `RBC_READ_ONLY` where you set it) and restart Claude. Ask *"check my Rekordbox setup"* to see whether it is on.

# Rekordbox Companion on Windows

Rekordbox Companion works the same on Windows 10 and 11 as on a Mac. There is no separate Windows installer:
the two release files *are* the installers, and each one is opened by the app it belongs to.

## Install (about a minute)

1. Download both files from the [latest release](https://github.com/byw1/rekordbox-mcp/releases/latest):
   `Rekordbox-Companion.mcpb` and `com.byw1.rekordbox-companion.streamDeckPlugin`.
2. **Claude:** double-click `Rekordbox-Companion.mcpb`. The Claude desktop app opens and shows **Install**. Click it.
   If Windows asks which app should open the file, pick **Claude** and tick *Always use this app*.
3. **Stream Deck:** double-click the `.streamDeckPlugin` file. The Stream Deck app (7.1 or newer) installs it.
   Drag the **Rekordbox Companion** keys onto your deck.
4. Ask Claude: *"Check my Rekordbox setup."*

Neither file is a program that Windows runs by itself, so SmartScreen does not show its "Windows protected your PC" warning.
Claude and Stream Deck each check the file before installing it.

## Where it looks for your library

| What | Default location |
|---|---|
| Library (`master.db`) | `%APPDATA%\Pioneer\rekordbox\master.db` |
| Library moved in Rekordbox preferences | read from `%APPDATA%\Pioneer\rekordboxAgent\storage\options.json` |
| Analysis files (waveforms, cues, phrases) | `%APPDATA%\Pioneer\rekordbox\share\PIONEER\USBANLZ` |
| Rekordbox Companion's own files (saved sets, backups) | `%APPDATA%\Rekordbox Companion` |
| Exported playlists | `Music\Rekordbox Companion` |

If your library lives somewhere else, set the folder in Claude under **Settings → Extensions → Rekordbox Companion**,
or in any Stream Deck key's settings under **Library location**. Paths like `D:\DJ\rekordbox`, `"D:\DJ\rekordbox\master.db"`
(with quotes, as Explorer's *Copy as path* gives you) and `file:///D:/DJ/rekordbox` all work.

## Windows-specific notes

- **Changing your library needs Rekordbox closed.** Companion checks for `rekordbox.exe` in the task list before writing.
  If Rekordbox is minimised to the tray, quit it from the tray icon.
- **Drive letters change.** Tracks on a USB drive that comes back as a different letter show as *missing* in the
  library health check. Plug the drive into the same port, or fix the letter in Disk Management.
- **OneDrive "Files On-Demand".** If your Music folder is synced with OneDrive and set to online-only,
  file checks can be slow the first time. Right-click the folder and choose *Always keep on this device*.
- **Antivirus.** Some antivirus tools briefly lock `master.db` while scanning. If that happens Companion says the file
  is busy; wait a few seconds and ask again.

## What CI tests on Windows

Every pull request runs the full test suite on `windows-latest` as well as Linux and macOS
(see `.github/workflows/ci.yml`, job `smoke-mac-windows`). That includes:

- starting the built Claude extension over stdio and calling every tool against the encrypted test library;
- the Stream Deck plugin's library reading, set stepping and key rendering;
- library location with Windows paths, quoted paths and `file://` URLs;
- detecting `rekordbox.exe` in `tasklist` output before writing;
- previewed edits, backup, atomic swap and undo on NTFS.

What CI can't cover is the real Claude and Stream Deck apps on a real Windows PC with a real Rekordbox 7 library.
That check is on the [release checklist](listing/SUBMIT.md#before-you-submit).

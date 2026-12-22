# Rekordbox Companion on Linux

Rekordbox itself doesn't run on Linux, but Rekordbox Companion does. Give it a library from another computer, or a USB stick you play from.

Use it [in an AI app](ai-apps.md) or [on the command line](command-line.md). The quickest check, with a stick or drive plugged in:

```bash
npx -y https://github.com/byw1/rekordbox-mcp/releases/latest/download/rekordbox-companion.tgz check
```

(Not on npm yet? [Run it from the source](ai-apps.md#run-it-from-the-source).)

## From a USB stick or SD card

Plug in a stick you exported from Rekordbox. If there's no full library on the computer, the stick becomes the library: search it, see what mixes, plan a set.

A stick holds less than a full library, so these stay empty: play history, My Tags and track colours. Cues, beat grids and phrases work. Sticks are read-only here.

To use a stick when you also have a library, add `--library /media/you/STICK`.

It reads the classic export (`PIONEER/rekordbox/export.pdb`). A stick that only has the newer OneLibrary format can't be read yet.

## From a copied library

Copy the whole `rekordbox` folder from your Mac or PC into your home folder. Close Rekordbox first, so nothing is left half-saved.

| Copy from | |
|---|---|
| Mac | `~/Library/Pioneer/rekordbox` |
| Windows | `%APPDATA%\Pioneer\rekordbox` |

You get everything, including history and My Tags. The music itself stays behind, so audio previews and "is this file missing?" checks don't work with a copy.

Changes you make here change the copy, not your real library.

## Where it looks

In this order:

1. `--library`, or the `RBC_LIBRARY_PATH` environment variable
2. `rekordbox` in your home, `Music` or `Documents` folder
3. Rekordbox under Wine (`~/.wine`, `$WINEPREFIX`, Bottles)
4. Mounted Windows, Mac and external drives, under `/media`, `/run/media` and `/mnt`
5. USB sticks and SD cards exported for CDJs

`rekordbox-companion libraries` lists everything it can see.

Its own files (saved sets, backups, cache) are in `~/.local/share/rekordbox-companion`.

## What we tested

The full test suite runs on Ubuntu for every change, including finding libraries in the places above and opening a real Rekordbox USB export. Rekordbox under Wine hasn't been tried with the real app, only with a library in the right folder.

The Claude desktop app has a Linux beta for Ubuntu and Debian. The extension is marked as supporting Linux, but we haven't tried installing it there. If it doesn't install, add it by hand: `rekordbox-companion setup claude-desktop`.

The Stream Deck plugin needs a Mac or Windows PC.

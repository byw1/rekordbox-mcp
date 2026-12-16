# Privacy

Rekordbox Companion runs entirely on your computer.

- It reads your Rekordbox library (`master.db` and analysis files) into memory. It only changes the library when you ask for an edit and agree to the preview, and it backs it up first.
- It writes only its own files: saved sets, backups, the edit history and the diagnostics reports you ask for in its app-data folder, and playlist files you ask for in `Music/Rekordbox Companion`.
- It sends nothing over the network by default. There are no accounts, and usage statistics are **off** unless you turn them on.
- In Claude, the answers to your questions (track names, BPM, keys and so on) are shared with Claude as part of your conversation, under Anthropic's privacy policy. Nothing else from your library is sent.

## Usage statistics (opt-in)

If you turn on *Share anonymous usage statistics* in the extension settings, or ask Claude to turn usage stats on, the extension counts per day:

- which of its tools ran, whether they worked and roughly how long they took (buckets such as "under 1 second")
- the kind of error, never its text (for example "Rekordbox was open")
- app version, operating system, Rekordbox database version and a library size bucket (for example "5k–20k tracks")
- a random id created when you opt in, so days can be counted together. It is not linked to you or your Claude account.

It never collects track, artist, playlist or file names, folder paths, search text, anything you type, your name or email. Every value is checked against an allow-list before it is stored, so free text can't slip in.

Everything waiting to be sent is in a readable file (`telemetry/pending.json` in the app-data folder); ask Claude *"show my usage stats"* to see it. Turning statistics off deletes the id and anything not yet sent. `RBC_TELEMETRY=off` in the environment turns them off for good, for managed machines.

There is no statistics server yet, so today nothing leaves your computer even with statistics on. If the project adds one, its address will be listed here and in the release notes before any data is sent.

## Diagnostics reports

When you ask Claude to *"create a diagnostics report"*, the extension saves a Markdown file you can attach to a bug report. It contains versions, your operating system, library size, the Rekordbox database layout (table and column names), setup and file checks, and recent error messages. Your home folder and user name become `~` and `<user>`, the library and app folders become `<library folder>` and `<companion folder>`, and quoted names, file names and email addresses are removed. Nothing is sent: you decide whether to attach it.

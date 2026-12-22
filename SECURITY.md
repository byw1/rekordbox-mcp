# Security policy

Rekordbox Companion reads and, when asked, writes a DJ's Rekordbox library. We treat anything that could damage a library, leak its contents, or run code a user didn't expect as a security issue.

## Supported versions

| Version | Supported |
|---|---|
| Latest release | ✓ |
| `main` | ✓ |
| Older releases | Please update first |

## Reporting a vulnerability

**Please don't open a public issue.** Use GitHub's private reporting instead:
[Report a vulnerability](https://github.com/byw1/rekordbox-mcp/security/advisories/new).

Include what you found, how to reproduce it (with a [sample library](CONTRIBUTING.md#try-your-change-against-the-sample-library), never a real one), and the impact you think it has. You'll get an acknowledgement within 3 working days and a plan within 10. We'll credit you in the release notes unless you'd rather stay anonymous.

## In scope

- Any way for the Claude extension or Stream Deck plugin to write to `master.db` without the preview → confirm → backup flow
- Any way to change a library or USB stick while read-only mode is on
- Corrupting a library or a backup, or making undo fail silently
- SQL injection or escaping the read-only sandbox of `query_library`
- Path traversal through playlist names, XML import, saved sets or settings
- Anything that sends library data off the user's computer
- Malicious `rekordbox.xml` or analysis files that crash or hang the apps

## Out of scope

- The fact that Rekordbox's database key is public. It has been published by the community for years (see pyrekordbox); this project does not add to that exposure.
- Issues in Rekordbox, Claude or the Stream Deck app themselves. Report those to their vendors.

## Automatic checks

- **CodeQL** scans the code and the workflows on every pull request and every week.
- **npm audit** fails the build if a package we ship has a known vulnerability. Dependabot proposes updates.
- **[OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/byw1/rekordbox-mcp)** rates the repository's security practices independently.
- **Fuzzing** feeds damaged libraries and analysis files to the readers every night.
- **Releases** carry SHA-256 checksums and GitHub build provenance ([how to check](docs/signing.md)).

## Our safety design

**Read-only mode** in the extension settings (or `RBC_READ_ONLY=1`) turns off every change to the library and USB sticks.

See [Is it safe for my library?](README.md#is-it-safe-for-my-library) and [the architecture guide](docs/guide/architecture.md#safe-writes).

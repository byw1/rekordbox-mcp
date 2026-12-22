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
- Corrupting a library or a backup, or making undo fail silently
- SQL injection or escaping the read-only sandbox of `query_library`
- Path traversal through playlist names, XML import, saved sets or settings
- Anything that sends library data off the user's computer
- Malicious `rekordbox.xml` or analysis files that crash or hang the apps

## Out of scope

- The fact that Rekordbox's database key is public. It has been published by the community for years (see pyrekordbox); this project does not add to that exposure.
- Issues in Rekordbox, Claude or the Stream Deck app themselves. Report those to their vendors.

## Our safety design

See [Is it safe for my library?](README.md#is-it-safe-for-my-library) and [the architecture guide](docs/guide/architecture.md#safe-writes).

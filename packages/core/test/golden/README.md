# Golden library snapshots

`golden.test.ts` opens each library in `../fixtures/golden/<profile>/` and compares
everything the core API returns with `<profile>.json` here.

| Profile | What it stands for |
|---|---|
| `rb6-early` | Rekordbox 6 schema with optional columns and tables removed (older or partial libraries) |
| `rb6` | The real Rekordbox 6 schema (from pyrekordbox's test data), unchanged |
| `rb7.0` | Rekordbox 6 schema plus unknown extra columns and tables, DBVersion 7000 |
| `rb7.3-wal` | The `rb7.0` shape with committed changes only in `master.db-wal` and an uncommitted tail, as Rekordbox leaves it while open |

All four hold the same synthetic collection, with awkward data on purpose: Japanese
and NFD text, blank fields, soft-deleted rows, dangling IDs, streaming tracks,
Windows and `file://` paths, 0–255 ratings, a broken smart list.

**These are synthetic shapes, not libraries written by those Rekordbox versions.**
They prove the reader tolerates schema drift. They don't prove we match a real
7.3 library byte for byte. To close that gap, a contributor with a given version
can run the reader against their own library and open an issue with the output
of the diagnostics report (no track data needed).

Regenerate the fixtures (needs `pip install sqlcipher3-binary` and pyrekordbox's
`master_unlocked.db`):

    npm run fixtures:golden -- "/path/to/pyrekordbox/.testdata/rekordbox 6/master_unlocked.db"

Accept intended changes to the snapshots with `npx vitest run golden -u` and review the diff.

# Releasing

Both apps (the Claude extension and the Stream Deck plugin) share one version number and ship together.

**Only a maintainer publishes a release.** Nothing in CI tags or publishes on its own.

## Versioning

[Semantic Versioning](https://semver.org/). Before 1.0:

- **patch** (0.3.1): fixes only, no changed tool arguments or settings.
- **minor** (0.4.0): new features; tool arguments may change.

After 1.0, a breaking change to tool arguments, saved-set files or Stream Deck settings needs a major version.

## Steps

1. Make sure `main` is green and [CHANGELOG.md](CHANGELOG.md) *Unreleased* describes everything DJs will notice.
2. Run **Actions → Prepare release → Run workflow** with `patch`, `minor` or `major`.
   (Locally: `npm run version:bump -- minor`, then open a PR yourself.)
3. Review the "Release vX.Y.Z" PR: version numbers in all manifests, the changelog section, and test the installers attached to its CI run on a real Mac and a real Windows PC.
4. Merge it, then tag:
   ```bash
   git switch main && git pull
   git tag v0.4.0 && git push origin v0.4.0
   ```
5. CI builds `Rekordbox-Companion.mcpb` and `com.byw1.rekordbox-companion.streamDeckPlugin`, creates the GitHub release with the text from `.github/release-body.md` plus auto-generated notes (grouped by PR label, see `.github/release.yml`), and the website's download buttons point at it.
6. Optional: update the Claude extension directory and Elgato Marketplace listings (copy in [docs/listing](docs/listing/README.md)).

## Checks

- `npm run version:check` fails if any manifest disagrees with `package.json`.
- CI signs the Claude extension on release tags once the certificate secrets exist, attaches `SHA256SUMS.txt` and records build provenance. See [docs/signing.md](docs/signing.md).

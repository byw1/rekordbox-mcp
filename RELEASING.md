# Releasing

Both apps (the Claude extension and the Stream Deck plugin) share one version number and ship together.

**Only a maintainer publishes a release**, by pushing a version tag. CI then tests, builds and publishes to every channel in [docs/publishing.md](docs/publishing.md).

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
5. CI runs every test again. Only if all pass, it creates the GitHub release (text from `.github/release-body.md` plus notes grouped by PR label), then updates the MCP Registry, the Homebrew formula, the Claude Code plugin and, once set up, npm. If one of those fails, re-run that job alone.
6. winget and the Elgato Marketplace need an upload by hand. See [docs/publishing.md](docs/publishing.md).

## Checks

- `npm run version:check` fails if any manifest disagrees with `package.json`.
- CI signs the Claude extension on release tags once the certificate secrets exist, attaches `SHA256SUMS.txt` and records build provenance. See [docs/signing.md](docs/signing.md).

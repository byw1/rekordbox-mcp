# Signed installers

What each download carries today, what turns on proper signing, and what it costs.

## What every release has (no setup needed)

| | Claude extension (`.mcpb`) | Stream Deck plugin (`.streamDeckPlugin`) |
|---|---|---|
| SHA-256 checksum in `SHA256SUMS.txt` | ✅ | ✅ |
| [Build provenance](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations) (proves GitHub Actions built it from this repo's tagged commit) | ✅ | ✅ |
| Publisher signature | when a certificate is configured (below) | through the Elgato Marketplace (below) |

Anyone can check a download:

```bash
gh attestation verify Rekordbox-Companion.mcpb --repo byw1/rekordbox-mcp
shasum -a 256 -c SHA256SUMS.txt          # macOS
certutil -hashfile Rekordbox-Companion.mcpb SHA256   # Windows
node scripts/sign-installers.mjs verify Rekordbox-Companion.mcpb   # shows who signed it
```

## Why there's no Apple notarization or Windows Authenticode

Both installers are zip files that Claude Desktop and the Stream Deck app open and unpack themselves. They contain JavaScript, not programs, so macOS Gatekeeper and Windows SmartScreen never run them, and notarization and Authenticode have nothing to attach to. The warnings a DJ can see come from the two host apps, so those are what we sign for:

- **Claude Desktop** labels an extension without an MCPB signature as unverified.
- **Stream Deck** installs any `.streamDeckPlugin` without a signature prompt; plugins installed from the **Elgato Marketplace** are distributed and signed by Elgato.

If we ever ship a native helper app or a `.pkg`/`.dmg`, it would need an Apple Developer ID certificate and notarization (Apple Developer Program, US$99/year) and Windows Authenticode; the workflow has room for that, but nothing needs it today.

## Turning on the Claude extension signature

`scripts/sign-installers.mjs sign` runs on every release tag. It does nothing until these repository secrets exist (Settings → Secrets and variables → Actions):

**What to buy:** an **OV code-signing certificate** from a CA in the macOS and Windows trust stores (SSL.com, DigiCert, Sectigo, Certum and others; roughly US$130–400 a year for an individual or company; identity checks take a few days). Claude Desktop accepts it only if it chains to a trusted root and has the *Code Signing* extended key usage. A self-signed certificate does not count.

Since June 2023, CAs must keep code-signing keys in hardware, so you get either a USB token or a cloud key. For CI, pick a **cloud key** (SSL.com eSigner, DigiCert KeyLocker, Certum SimplySign):

| Secret | Value |
|---|---|
| `MCPB_SIGN_CERT` | the certificate, PEM |
| `MCPB_SIGN_CHAIN` | the CA's intermediate certificate(s), PEM |
| `MCPB_SIGN_PKCS11_URI` | the key's PKCS#11 URI from the CA's instructions, e.g. `pkcs11:token=…;object=…;type=private` |
| `MCPB_SIGN_PKCS11_PIN` | the PIN, if any |

The CA's PKCS#11 module has to be installed on the runner; add its install step before "Sign the Claude extension" in `.github/workflows/ci.yml` (each CA documents a one-line GitHub Actions setup).

If you already hold an older certificate with an exportable key, set `MCPB_SIGN_CERT`, `MCPB_SIGN_KEY` (PEM private key) and `MCPB_SIGN_CHAIN` instead.

The signature uses the same format as `mcpb sign` (a detached PKCS#7/CMS signature appended to the zip), so Claude Desktop reads it the same way. CI signs a copy with a throwaway certificate on every pull request (`selftest`) and checks it still unzips, verifies and rejects tampering, so the release step can't silently break.

> `mcpb verify` from `@anthropic-ai/mcpb` 2.x reports every file as unsigned, because the library it uses can't verify PKCS#7 signatures. Use `node scripts/sign-installers.mjs verify` instead.

## Stream Deck: the Elgato Marketplace

1. Create a Maker account in the [Elgato Maker Console](https://maker.elgato.com) (free).
2. Submit `com.byw1.rekordbox-companion.streamDeckPlugin` with the listing copy in [docs/listing](listing/README.md).
3. After review, DJs install it from inside the Stream Deck app with one click, and updates arrive automatically.

The GitHub download keeps working for people who prefer it.

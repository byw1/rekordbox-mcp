#!/usr/bin/env node
/**
 * Signs the release installers and writes checksums.
 *
 *   node scripts/sign-installers.mjs sign       sign out/Rekordbox-Companion.mcpb (if a certificate is configured)
 *   node scripts/sign-installers.mjs verify     check the signature and print who signed it
 *   node scripts/sign-installers.mjs checksums  write out/SHA256SUMS.txt for every download
 *   node scripts/sign-installers.mjs selftest   sign with a throwaway certificate and verify (CI, every PR)
 *
 * The Claude extension (.mcpb) carries an MCPB signature: a detached PKCS#7 /
 * CMS signature appended to the file between MCPB_SIG_V1 and MCPB_SIG_END,
 * the same format `mcpb sign` writes. Claude Desktop shows a signed extension
 * with its publisher instead of the "unsigned" notice. Two ways to sign:
 *
 *   1. PEM key (an older code-signing certificate whose key you can export):
 *        MCPB_SIGN_CERT   PEM certificate
 *        MCPB_SIGN_KEY    PEM private key
 *        MCPB_SIGN_CHAIN  PEM intermediate certificate(s), optional
 *
 *   2. Key in a cloud HSM (what CAs issue since June 2023, e.g. SSL.com eSigner,
 *      DigiCert KeyLocker, Certum SimplySign): OpenSSL signs through PKCS#11.
 *        MCPB_SIGN_CERT        PEM certificate
 *        MCPB_SIGN_CHAIN       PEM intermediates, optional
 *        MCPB_SIGN_PKCS11_URI  key URI, e.g. "pkcs11:token=...;object=...;type=private"
 *        MCPB_SIGN_PKCS11_PIN  PIN, if the token needs one
 *        (the CA's PKCS#11 module must be installed and configured on the runner)
 *
 * With neither configured, `sign` leaves the file unsigned and says so: unsigned
 * builds still install, Claude Desktop just labels them unverified.
 *
 * The Stream Deck plugin has no signature of its own: Elgato signs plugins it
 * distributes through the Marketplace. Both installers are zip files that the
 * host apps open, not programs, so Apple notarization and Windows Authenticode
 * don't apply to them. See docs/signing.md.
 *
 * Note: `mcpb verify` 2.x always reports "unsigned" because node-forge cannot
 * verify PKCS#7, so this script verifies with OpenSSL instead.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out');
const MCPB = join(OUT, 'Rekordbox-Companion.mcpb');
const HEADER = Buffer.from('MCPB_SIG_V1');
const FOOTER = Buffer.from('MCPB_SIG_END');

const openssl = (args, opts = {}) => execFileSync('openssl', args, { stdio: ['pipe', 'pipe', 'pipe'], ...opts });
const pemFrom = (dir, name, value) => {
  if (!value) return null;
  // Secrets may hold the PEM text itself or a path to it.
  if (!value.includes('-----BEGIN') && existsSync(value)) return value;
  const p = join(dir, name);
  writeFileSync(p, value.endsWith('\n') ? value : `${value}\n`, { mode: 0o600 });
  return p;
};

/** Split a signed .mcpb into the original zip and the DER signature. */
export function splitSigned(buf) {
  const end = buf.lastIndexOf(FOOTER);
  if (end < 0 || end + FOOTER.length !== buf.length) return { content: buf, signature: null };
  const start = buf.lastIndexOf(HEADER, end);
  if (start < 0) return { content: buf, signature: null };
  const len = buf.readUInt32LE(start + HEADER.length);
  const sig = buf.subarray(start + HEADER.length + 4, start + HEADER.length + 4 + len);
  if (start + HEADER.length + 4 + len !== end) throw new Error('signature block length does not match');
  return { content: buf.subarray(0, start), signature: sig };
}

function block(der) {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(der.length, 0);
  return Buffer.concat([HEADER, len, der, FOOTER]);
}

export function sign(file = MCPB, env = process.env) {
  const original = readFileSync(file);
  if (splitSigned(original).signature) throw new Error(`${file} is already signed`);
  const dir = mkdtempSync(join(tmpdir(), 'rbc-sign-'));
  try {
    const cert = pemFrom(dir, 'cert.pem', env.MCPB_SIGN_CERT);
    const key = pemFrom(dir, 'key.pem', env.MCPB_SIGN_KEY);
    const chain = pemFrom(dir, 'chain.pem', env.MCPB_SIGN_CHAIN);
    const uri = env.MCPB_SIGN_PKCS11_URI;
    if (!cert || (!key && !uri)) {
      console.log('No signing certificate configured (MCPB_SIGN_CERT + MCPB_SIGN_KEY or MCPB_SIGN_PKCS11_URI): leaving the extension unsigned.');
      return false;
    }
    const unsigned = join(dir, 'unsigned.mcpb');
    writeFileSync(unsigned, original);
    // Detached CMS over the exact bytes, SHA-256, with contentType, messageDigest
    // and signingTime attributes: the structure `mcpb sign` produces.
    const args = ['cms', '-sign', '-binary', '-md', 'sha256', '-outform', 'DER', '-in', unsigned, '-signer', cert];
    if (chain) args.push('-certfile', chain);
    if (key) args.push('-inkey', key);
    else {
      args.push('-engine', 'pkcs11', '-keyform', 'engine', '-inkey', uri);
      if (env.MCPB_SIGN_PKCS11_PIN) args.push('-passin', 'env:MCPB_SIGN_PKCS11_PIN');
    }
    const der = openssl(args, { env });
    writeFileSync(file, Buffer.concat([original, block(der)]));
    console.log(`Signed ${file} (${der.length}-byte signature)`);
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Checks the signature matches the file. With trusted=true also checks the
 * certificate chains to the system's trusted roots for code signing.
 */
export function verify(file = MCPB, { trusted = false, caFile } = {}) {
  const { content, signature } = splitSigned(readFileSync(file));
  if (!signature) return { signed: false };
  const dir = mkdtempSync(join(tmpdir(), 'rbc-verify-'));
  try {
    writeFileSync(join(dir, 'content'), content);
    writeFileSync(join(dir, 'sig.der'), signature);
    const args = ['cms', '-verify', '-binary', '-inform', 'DER', '-in', join(dir, 'sig.der'), '-content', join(dir, 'content'), '-out', join(dir, 'null'), '-signer', join(dir, 'certs.pem')];
    if (!trusted) args.push('-noverify'); // signature only, not the chain
    else {
      args.push('-purpose', 'any'); // EKU checked below: older OpenSSL has no "codesign" purpose
      if (caFile) args.push('-CAfile', caFile);
    }
    openssl(args);
    const subject = openssl(['x509', '-in', join(dir, 'certs.pem'), '-noout', '-subject', '-issuer', '-enddate', '-nameopt', 'oneline'], { encoding: 'utf8' }).trim();
    if (trusted) {
      const eku = openssl(['x509', '-in', join(dir, 'certs.pem'), '-noout', '-ext', 'extendedKeyUsage'], { encoding: 'utf8' });
      if (!/Code Signing/i.test(eku)) throw new Error('certificate is not for code signing');
    }
    return { signed: true, trusted, details: subject };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checksums(dir = OUT) {
  const files = readdirSync(dir).filter((f) => /\.(mcpb|streamDeckPlugin|tgz|zip)$/.test(f)).sort();
  const lines = files.map((f) => `${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}  ${f}`);
  writeFileSync(join(dir, 'SHA256SUMS.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  return lines;
}

/** Signs a copy with a throwaway self-signed code-signing certificate and checks everything still works. */
async function selftest() {
  const dir = mkdtempSync(join(tmpdir(), 'rbc-selftest-'));
  try {
    const cert = join(dir, 'cert.pem');
    const key = join(dir, 'key.pem');
    openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=Rekordbox Companion self-test', '-addext', 'extendedKeyUsage=codeSigning', '-addext', 'keyUsage=digitalSignature']);
    const copy = join(dir, 'Rekordbox-Companion.mcpb');
    const before = readFileSync(MCPB);
    writeFileSync(copy, before);
    if (!sign(copy, { ...process.env, MCPB_SIGN_CERT: cert, MCPB_SIGN_KEY: key, MCPB_SIGN_PKCS11_URI: '' })) throw new Error('did not sign');
    const v = verify(copy, { trusted: true, caFile: cert });
    if (!v.signed || !v.details.includes('self-test')) throw new Error(`verify failed: ${JSON.stringify(v)}`);
    // The signed file must still be the same extension: same zip bytes, and still a readable zip.
    const { content } = splitSigned(readFileSync(copy));
    if (!content.equals(before)) throw new Error('signing changed the bundle');
    const { createRequire } = await import('node:module');
    const fflate = createRequire(join(ROOT, 'package.json'))('fflate');
    const files = Object.keys(fflate.unzipSync(new Uint8Array(readFileSync(copy))));
    if (!files.includes('manifest.json')) throw new Error('signed bundle no longer unzips');
    // Tampering must be caught.
    const tampered = readFileSync(copy);
    tampered[100] ^= 0xff;
    writeFileSync(copy, tampered);
    let caught = false;
    try {
      verify(copy);
    } catch {
      caught = true;
    }
    if (!caught) throw new Error('a tampered file still verified');
    console.log('signing self-test passed: signs, verifies, unzips, rejects tampering');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'sign') {
    const signed = sign();
    if (signed) console.log(verify(MCPB).details);
  } else if (cmd === 'verify') {
    const r = verify(process.argv[3] ?? MCPB, { trusted: process.argv.includes('--trusted') });
    console.log(r.signed ? r.details : 'not signed');
  } else if (cmd === 'checksums') checksums(process.argv[3]);
  else if (cmd === 'selftest') await selftest();
  else {
    console.error('usage: sign-installers.mjs sign | verify [file] [--trusted] | checksums | selftest');
    process.exit(2);
  }
}

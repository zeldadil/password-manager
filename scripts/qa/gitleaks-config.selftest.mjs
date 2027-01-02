#!/usr/bin/env node
/**
 * gitleaks-config.selftest.mjs — t_e8647881 non-vacuity proof that the REPO
 * gitleaks config (.gitleaks.toml) flags an age X25519 private key, i.e. the
 * ADR-015 backup key. `.gitleaks.toml` does not extend gitleaks' default rules,
 * so the `age-secret-key` rule only exists because this repo declares it; this
 * self-test fails if that rule is removed, loosened or tightened the wrong way.
 *
 * No key literal lives in this file or anywhere in the repo: every key is
 * generated at run time (32 random bytes, bech32-encoded with the age HRP
 * `AGE-SECRET-KEY-`, exactly what `age-keygen` writes), written to a private
 * temp dir, scanned with `gitleaks dir -c <config> --redact`, then deleted.
 *
 *   P*  positive controls → exactly 1 finding, rule `age-secret-key`
 *       P1 an `age-keygen`-shaped identity file NOT named *.key (id.txt)
 *       P2 the key pasted mid-line in a markdown note
 *       P3 the key as a JSON string value
 *   N*  nearest non-keys → 0 findings (pin the charset and the length)
 *       N1 51 payload chars + 6 checksum = 57 (one char short)
 *       N2..N5 58 chars with one char outside the bech32 alphabet (B, I, O, 1)
 *       N6 the public recipient shape `age1…` (not a secret)
 *   R   every finding is redacted and the generated key never appears in
 *       gitleaks' stdout / stderr / JSON report
 *
 * gitleaks binary: $GITLEAKS_BIN, else `gitleaks` on PATH. CI (`secret-scan`)
 * downloads the same pinned 8.24.3 release the scan itself uses.
 *
 * Usage: node scripts/qa/gitleaks-config.selftest.mjs [--config <path>] [--keep]
 *   --config  config to test (default: <repo>/.gitleaks.toml) — used by the
 *             mutation runs in tests/evidence/t_e8647881/
 * Exit 0 = all cases pass · 1 = a case failed · 2 = gitleaks not runnable.
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
export const RULE_ID = 'age-secret-key';

// ── bech32 (BIP-173), the encoding age uses for identities ───────────────────
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i += 1) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function hrpExpand(hrp) {
  const out = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}

function toWords(bytes) {
  const out = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) out.push((acc << (5 - bits)) & 31);
  return out;
}

/** bech32-encode `bytes` under `hrp` (lower-case), as age does. */
export function bech32Encode(hrp, bytes) {
  const data = toWords(bytes);
  const pm = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [];
  for (let i = 0; i < 6; i += 1) checksum.push((pm >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((w) => CHARSET[w]).join('')}`;
}

/** A fresh, throw-away age X25519 identity in `age-keygen`'s upper-case form. */
export function generateAgeIdentity() {
  return bech32Encode('age-secret-key-', randomBytes(32)).toUpperCase();
}

// ── gitleaks runner ──────────────────────────────────────────────────────────
function gitleaksBin() {
  return process.env.GITLEAKS_BIN || 'gitleaks';
}

function scan(dir, config, reportPath) {
  const r = spawnSync(
    gitleaksBin(),
    ['dir', dir, '-c', config, '--redact', '--no-banner', '-f', 'json', '-r', reportPath, '--exit-code', '1'],
    { encoding: 'utf8' },
  );
  let findings = null;
  let report = '';
  try {
    report = readFileSync(reportPath, 'utf8');
    findings = JSON.parse(report);
  } catch {
    findings = null;
  }
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, report, findings, error: r.error };
}

// ── main ─────────────────────────────────────────────────────────────────────
function main() {
  const args = process.argv.slice(2);
  const keep = args.includes('--keep');
  const ci = args.indexOf('--config');
  const config = resolve(ci >= 0 ? args[ci + 1] : join(REPO, '.gitleaks.toml'));

  const v = spawnSync(gitleaksBin(), ['version'], { encoding: 'utf8' });
  if (v.error || v.status !== 0) {
    console.error(`gitleaks-config.selftest: cannot run '${gitleaksBin()}' (set GITLEAKS_BIN)`);
    process.exit(2);
  }
  console.log(`gitleaks ${v.stdout.trim()} · config ${config}`);

  const root = mkdtempSync(join(tmpdir(), 'gitleaks-age-selftest-'));
  let failed = 0;
  const secrets = [];

  const check = (name, files, expected) => {
    const dir = join(root, name, 'src');
    mkdirSync(dir, { recursive: true });
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), body, { mode: 0o600 });
    }
    const res = scan(dir, config, join(root, name, 'report.json'));
    const problems = [];
    if (res.error) problems.push(`spawn error ${res.error.message}`);
    if (!Array.isArray(res.findings)) problems.push('no JSON report');
    const list = Array.isArray(res.findings) ? res.findings : [];
    const rules = list.map((f) => f.RuleID);
    if (expected === 1) {
      if (list.length !== 1 || rules[0] !== RULE_ID) problems.push(`expected 1 × ${RULE_ID}, got [${rules.join(', ')}]`);
      if (res.status !== 1) problems.push(`expected exit 1, got ${res.status}`);
      for (const f of list) if (f.Secret !== 'REDACTED') problems.push('finding not redacted');
    } else {
      if (list.length !== 0) problems.push(`expected 0 findings, got [${rules.join(', ')}]`);
      if (res.status !== 0) problems.push(`expected exit 0, got ${res.status}`);
    }
    // R: the generated key material must never be echoed by gitleaks.
    for (const s of secrets) {
      const payload = s.slice(16, 50); // a 34-char slice unique to that key
      if (res.out.includes(payload) || res.report.includes(payload)) problems.push('key material in gitleaks output');
    }
    const ok = problems.length === 0;
    if (!ok) failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${expected === 1 ? `flagged as ${RULE_ID}` : 'not flagged'}: ` +
      `${list.length} finding(s), exit ${res.status}${ok ? '' : ` · ${problems.join('; ')}`}`);
  };

  const key = () => {
    const k = generateAgeIdentity();
    secrets.push(k);
    return k;
  };
  // Replace one payload char (position 20 of the 58) by `c`.
  const withChar = (k, c) => `${k.slice(0, 16 + 20)}${c}${k.slice(16 + 21)}`;

  try {
    const k1 = key();
    if (!/^AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}$/.test(k1) || k1.length !== 74) {
      console.log('FAIL generator — not an age-keygen-shaped identity');
      failed += 1;
    }
    check('P1-age-keygen-file', {
      'id.txt': `# created: 2027-01-02T00:00:00Z\n# public key: (omitted by the self-test)\n${k1}\n`,
    }, 1);
    check('P2-markdown-paste', {
      'docs/restore-notes.md': `# Restore notes\n\nBackup identity for the drill: \`${key()}\` — rotate after use.\n`,
    }, 1);
    check('P3-json-value', { 'ops/config.json': `{"identity":"${key()}"}\n` }, 1);

    const short = key();
    check('N1-57-chars', { 'n.txt': `${short.slice(0, 73)}\n` }, 0);
    for (const [i, c] of [['N2', 'B'], ['N3', 'I'], ['N4', 'O'], ['N5', '1']]) {
      check(`${i}-char-${c}-outside-bech32`, { 'n.txt': `${withChar(key(), c)}\n` }, 0);
    }
    const pub = bech32Encode('age', randomBytes(32));
    check('N6-public-recipient', { 'n.txt': `# public key: ${pub}\n` }, 0);
  } finally {
    if (keep) console.log(`kept ${root}`);
    else rmSync(root, { recursive: true, force: true });
  }

  console.log(failed === 0 ? 'gitleaks-config.selftest: all cases pass' : `gitleaks-config.selftest: ${failed} case(s) FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();

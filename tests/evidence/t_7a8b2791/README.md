# Evidence — t_7a8b2791 (BE-OPB-1: pm-v1 client derivation in `packages/crypto`)

Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` (master), Part A §1, §2.1, §3.2 and
Part C §1, §5, §8 (C overrides A).

Branch `backend/t_7a8b2791-client-derivation`. Every file in this folder was produced by the
commands below on that branch (Node v22.23.4, pnpm install --frozen-lockfile). None of them contains a
derived value: tests compare values inside assertions and print only test names.

| File | Command | Result |
|---|---|---|
| `crypto-unit.txt` | `cd packages/crypto && npx vitest run --reporter=verbose` | 4 files, 106 tests passed (36 new in `tests/client-derivation.test.ts`) |
| `crypto-typecheck.txt` | `cd packages/crypto && pnpm typecheck` | exit 0 |
| `scan-test-data.txt` | `node scripts/qa/scan-test-data.mjs` | 14 findings, same count as master (baseline 14); 0 in the new files |
| `gitleaks.txt` | `gitleaks detect --source . --log-opts="origin/master..HEAD" --redact` | no leaks found |

`apps/services/api` and `apps/web` typecheck (`pnpm typecheck`) also pass with the new `exports` map in
`packages/crypto/package.json` (exit 0, not saved here).

## What was built

`packages/crypto/src/client-derivation.ts`, exposed as `@password-manager/crypto/client`
(browser-safe: imports only `./kdf-params` and `argon2-browser`; everything else is WebCrypto).

- `encodeMasterPassword(pw)` — NFC, then UTF-8 (C §1).
- `deriveClientKeys(pw, salt16, verifierSecret32)` → `{ vaultKey, authProof }`:
  Argon2id with `KDF_PARAMS` imported from `kdf-params.ts` (A §1.1) → HKDF-SHA256 with `salt = user.salt`
  and the frozen info strings `pm-v1/vault-encryption-key` / `pm-v1/auth-verifier`, L = 32 (A §1.2, C §5)
  → `authProof = HMAC-SHA256(authVerifierKey, verifierSecret)` (A §1.3).
- `wrapVaultKey(vaultKey, plaintext32)` / `unwrapVaultKey(vaultKey, wrapped)` — AES-256-GCM, random 12-byte
  IV, 16-byte tag, no AAD (A §2.1, §3.2).
- `hkdfSha256(ikm, salt, info, L)` — the generic RFC 5869 primitive, built with the same parameter
  construction as the derivation, for the RFC test vector.

The server barrel `src/index.ts` deliberately does **not** re-export these (C §8: the server runs no
derivation).

## AC → test map (`packages/crypto/tests/client-derivation.test.ts`)

| AC | Evidence |
|---|---|
| AC1 NFC → Argon2id (`KDF_PARAMS`, never duplicated) → HKDF (frozen `pm-v1/…`, salt = user.salt) → authProof; WebCrypto | "pm-v1 frozen constants" (byte-exact info strings, `KDF_PARAMS.*` read from `kdf-params.ts`, no `65536` literal); "Argon2id step" (argon2-browser 1.18.0 under Node reproduces both frozen SEC-001 tags of the server binding); reference-vector block |
| AC2 wrap/unwrap AES-256-GCM, 12 B IV, 16 B tag; altered tag or ciphertext rejected | "wrapVaultKey / unwrapVaultKey" — sizes, fresh IV over 16 wraps, interop with `node:crypto` AES-256-GCM, every one of the 16 tag bytes and 32 ciphertext bytes flipped → rejected, altered IV / wrong key → rejected, wrong sizes → `RangeError` |
| AC3 RFC 5869 case 1 | "HKDF-SHA256 — RFC 5869 Appendix A.1, test case 1" (OKM matches; also cross-checked with `node:crypto` `hkdfSync`) |
| AC3 frozen reference vector | `tests/vectors/pm-v1-client-vectors.ts` `PM_V1_REFERENCE`; the frozen values are recomputed on every run by an independent path (native `argon2` + `hkdfSync` + `createHmac`); `deriveClientKeys` must give the frozen `authProof`, and its `vaultKey` must interoperate with the frozen key bytes in both directions |
| AC3 NFC and NFD give the same keys | "Unicode normalization" — same authProof, NFD key unwraps the NFC-wrapped record, plus a negative control (raw NFD bytes → different Argon2id output) |
| AC3 no key exported in clear (review) | "key confinement" — `deriveClientKeys` returns only `{ vaultKey, authProof }`; `vaultKey` and the unwrapped key are non-extractable and `exportKey` (raw, jwk) rejects them; exact module export list; source scan: no `exportKey`/`wrapKey`, no `console.`, no `node:` import, every `importKey`/`deriveKey`/`unwrapKey` passes `extractable = false` |

## Mutation check (run once by hand, code reverted afterwards)

Two deliberate defects were introduced in `src/client-derivation.ts` and the suite was run:

1. `masterPassword.normalize('NFC')` removed, and
2. `length: 256` removed from the HMAC `deriveKey` (WebCrypto would then derive a 64-byte HMAC key, not L = 32).

Result: `Tests 3 failed | 33 passed (36)` — "deriveClientKeys gives the frozen authProof",
"encodeMasterPassword maps NFC and NFD to the same UTF-8 bytes", "NFD password derives the same authProof
and the same vaultKey as NFC". After reverting both: 36/36 pass (see `crypto-unit.txt`).

## Test-only loader (no crypto change)

`argon2-browser` 1.18.0's Emscripten loader calls `fetch()` on a filesystem path whenever a global `fetch`
exists, which aborts under Node ≥ 18. `tests/setup/argon2-browser-node.ts` (vitest `setupFiles`) installs the
library's own `loadArgon2WasmModule` hook so the same pinned `dist/argon2.js` + `dist/argon2.wasm` are
loaded with `Module.wasmBinary`. Browsers do not use this file; the web app configures the loader itself and
the Playwright conformance spec covers the real engines.

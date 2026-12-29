# QA review round 1 — t_7a8b2791 (PR #174, head f5ffa552d7565830c0f06b6d62d835c7f5c14d83)

Reviewer: qa. Lens: artifact (cold read of the diff), plus execution and a mutation pass.
Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` on master (C overrides A).

## What was run (Node v22.23.4, pnpm 9.12.0, `pnpm install --frozen-lockfile`)

| Check | Result |
|---|---|
| `packages/crypto` vitest on PR head | 4 files, 106/106 passed |
| `packages/crypto` `tsc --noEmit` on PR head | exit 0 |
| PR head merged onto current `origin/master` (eb3138b) → crypto vitest | 106/106 passed |
| same merge → `node scripts/qa/validate-docs.mjs --checks=links --all-md` | RESULT: PASS (34 ok, 0 error) |
| `gitleaks git --log-opts=d3ddbeb..f5ffa55` | 2 commits scanned, no leaks found |
| CI run 52567219853, job `unit` log | `tests/client-derivation.test.ts (36 tests)` ran on the merge of f5ffa55 into d3ddbeb; all 11 checks SUCCESS |
| Mutation pass, 18 mutants on `src/client-derivation.ts` (`mutate.py`, output `mutation-run.txt`) | 15 killed, 3 survived (M14, M15, M18), no test timeouts |

## Acceptance criteria

- AC1: NFC → Argon2id (argon2-browser 1.18.0, `KDF_PARAMS` imported, not re-typed) → HKDF-SHA256
  (salt = user.salt, frozen `pm-v1/vault-encryption-key` / `pm-v1/auth-verifier`, L = 32) → HMAC-SHA256
  authProof over WebCrypto. The code matches A §1.1–§1.3 and C §5. Mutants M02–M08 and M17 (info swap, empty
  salt per key, HMAC length default, authProof message, Argon2i, iterations−1) are all killed.
- AC2: AES-256-GCM, random 12 B IV, 16 B tag, no AAD. Altered tag, ciphertext, IV, key and sizes are
  rejected. M09 (fixed IV), M13 (AAD added) and M16 (tag size check removed) are killed.
- AC3: RFC 5869 case 1 OK. The reference vector is recomputed on every run by an independent path
  (native argon2 + `hkdfSync` + `createHmac`). Key confinement: M10/M11/M12 killed.
  **The NFC pin is incomplete: see finding 1.**

## Findings

1. **Blocking: the NFC spec does not pin NFC.** Mutant M18 (`normalize('NFC')` → `normalize('NFKC')`)
   survives: 36/36 green. Every character of the reference passphrase (Å, ö, é, U+1F511) is identical under
   NFC and NFKC. A §1.4 itself names NFKC as the alternative, so a future change to NFKC, a frozen crypto
   constant (C §1), would pass the whole suite and change the keys of any password that contains a
   compatibility character. Required: add a character that NFC keeps and NFKC changes (e.g. U+FB01 `ﬁ`),
   either to the reference vector (recompute it through the independent path) or as a dedicated
   `encodeMasterPassword` + derivation assertion. Then show that M18 goes red. If architect's answer to the
   OpaqueString question (below) changes C §1, pin the decided profile instead.
2. **Blocking: the evidence claims something that is not true.** `tests/evidence/t_7a8b2791/README.md`
   ("Test-only loader") and the header of `packages/crypto/tests/setup/argon2-browser-node.ts` both say
   "the web app configures the loader itself". On the PR head, `grep -rn "argon2-browser\|loadArgon2WasmModule" apps`
   returns nothing. No browser bundle imports `@password-manager/crypto/client` yet. Reword it to the real
   state, for example: browser loader wiring belongs to FE-OPB-1 (t_2d3834a5), and the Playwright conformance
   spec covers argon2-browser itself.
3. **Escalation for architect, open before merge (not a backend defect).** C §1 reads "NFC (RFC 8265
   OpaqueString profile)". The full OpaqueString profile is more than NFC: it maps non-ASCII spaces to U+0020
   and rejects control characters and empty strings. That changes the derived keys, so it has to be decided
   before any account exists. The card's AC1 says NFC, and backend implemented NFC only and asked. Two more
   questions for architect, recorded by backend: what plaintext the wrapped vault key holds, and how B §2
   re-wraps it when `unwrapVaultKey` returns a non-extractable key.

### Non-blocking (no change required)

- M14: `unwrapVaultKey` could append the WebCrypto cause to its error and no test would notice. The cause
  holds no secret today.
- M15 and zeroing: removing `passwordBytes.fill(0)` survives (best effort, not an AC). `importHkdfIkm` makes
  a `copyBytes(argon2Output)` copy that is never zeroed, so the module doc's "argon2Output is zeroed" applies
  only to the original buffer. Zero that copy too, or soften the comment.
- Sibling consistency: the wire record (ciphertext / 12 B IV / 16 B tag kept apart, no AAD) matches A §2.1
  and §4.1, which BE-OPB-3 (t_d3d7ac3d) validates (16/32/32/12/16). The non-extractable unwrapped key fits
  FE-OPB-1 AC2 ("memory only").

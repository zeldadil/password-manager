# QA review round 2: t_7a8b2791 / PR #174 (execution lens)

- Reviewed head: `bf88b13be938c271161937904460caa82d40e4e2` (branch `backend/t_7a8b2791-client-derivation`)
- Base: `origin/master` `eb3138b`; local merge of the PR onto it: `2ec12c5` (no conflict)
- Toolchain: Node v22.23.4 (CI major), `pnpm install --frozen-lockfile`
- Reviewer: qa (independent, did not write the code)

## Round-1 findings: re-tested

| # | Round-1 finding | Re-test | Result |
|---|---|---|---|
| 1 | NFC not pinned against NFKC | Re-ran the round-1 mutant M18 (`normalize('NFKC')`) plus new nearest-alternative mutants M19 (`NFKD` then `NFC`) and M20 (`NFD`) | M18 KILLED (2 failures), M19 KILLED (2), M20 KILLED (7). The failing specs are the new U+FB01 tests, so they pin the choice. |
| 2 | False loader claim in the README and the setup header | `git grep -e argon2-browser -e loadArgon2WasmModule -- apps` (none); `git grep "configures the loader itself"` (none) | Fixed. The wording now points to FE-OPB-1 (t_2d3834a5). |
| n/b | Unwrap error could carry its WebCrypto cause | Round-1 M14 (message + `String(e)`) and new M21 (`{ cause: e }`, same message) | Both KILLED by "the unwrap error is opaque" |
| n/b | IKM copy never zeroed | Read the diff: `importHkdfIkm` wipes the copy in `finally` after `await importKey` | Done. M22 (drop the wipe) survives: you cannot observe a wipe from a JS test. Caveat, not a defect. |

## Execution

| Check | Result |
|---|---|
| crypto vitest, PR head | 4 files, 110/110 |
| crypto vitest, PR merged onto master | 4 files, 110/110 |
| typecheck after the merge: crypto / web / api | rc 0 / 0 / 0 |
| CI run 52569888426, unit job 162659159984 (log sha256 `add400a919bae45fbbcfbc757412837d53a43accc4166ea392fe2a15f0be8c7e`) | `✓ tests/client-derivation.test.ts (40 tests)`; crypto 110 passed; conclusion success on `bf88b13` |
| PR checks | 11/11 SUCCESS, MERGEABLE |
| gitleaks over `origin/master..bf88b13` | no leaks found |

## Mutation run: all 22 mutants on the round-2 head

Control: 40/40 green. 20 KILLED, 2 SURVIVED. Both survivors are memory-wipe mutants that a JS test cannot observe:

- M15: drop `passwordBytes.fill(0)`. It survived round 1 too.
- M22: drop the new IKM-copy wipe.

No failure was a timeout. The raw output is `mutation-round2-qa.txt`.

## Open item, not a backend defect

ADR-008 C §1 on `origin/master` still reads "NFC (RFC 8265 OpaqueString profile)". The card's AC1 says NFC, and the code implements NFC only. Architect has not answered on the card or on the PR. Full OpaqueString would change the derived keys for passwords with non-ASCII spaces or control characters. Architect has to decide this before merge. If C §1 changes, the card comes back for code and a pinned vector.

Two more backend questions are open for FE-OPB-1 / B §2: what plaintext the wrapped vault key holds, and how the key gets re-wrapped when the unwrapped key is non-extractable. Neither one changes this card's ACs.

## Acceptance criteria

- AC1 (NFC → Argon2id `KDF_PARAMS` → HKDF split → authProof over WebCrypto): met. The NFC choice is now pinned by M18, M19 and M20.
- AC2 (AES-256-GCM wrap, 12 B IV, 16 B tag, tamper rejected): met. M09, M13 and M16 are killed.
- AC3 (RFC 5869 case 1, frozen vector, NFC = NFD, confinement): met. M10, M11 and M12 are killed.

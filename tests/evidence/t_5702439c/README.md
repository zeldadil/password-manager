# Evidence — t_5702439c

Remove the dead exports of `packages/crypto` (security review t_72879f5b, ADR-008 C §8, AR-6).

Base: `origin/master` c4d49d9853d02edf29488ac149cd804b09ada5ab.

## What changed

| Item | Before | After |
|---|---|---|
| `src/jwt.ts` (second JWT module, `sub`/`aud` claims, signature compared with `!==`, no tests) | exported via `export * from './jwt'` | deleted |
| `src/vault.ts` (`encryptVaultData` / `decryptVaultData`) + `tests/vault.test.ts` | exported via `export * from './vault'` | deleted |
| `deriveVaultKey` / `registerMasterPassword` / `unlockVaultKey` / `KdfRegistrationRecord` | exported from `src/index.ts` (native `argon2`) | removed from `src/` |
| Native Argon2id reference that the conformance tests need | `deriveVaultKey` in `src/index.ts` | `tests/helpers/native-argon2id-reference.ts` (`nativeArgon2idRaw`, same code, test-only) |
| Server barrel surface | 5 reviewed + 12 legacy runtime exports (plus their types) | exactly `ARGON2_BROWSER_VERSION`, `ARGON2_VERSION`, `KDF_PARAMS`, `decrypt`, `encrypt` (+ type `StoredKdfParams`) |

No production behaviour change: the API imports only `KDF_PARAMS` from the barrel
(`apps/services/api/src/auth/{register,register-body,prelogin,change-password}.ts`),
and no other workspace imports the root barrel (`apps/web` uses `/client`).

Tests adjusted:

- `packages/crypto/tests/crypto.test.ts`: the register/unlock/storage/determinism
  blocks of the removed functions are gone (18 tests). The KDF_PARAMS and AEAD
  blocks stay, and the AEAD key is still derived with the same inputs
  (through the test helper).
- `argon2id-conformance.test.ts`, `client-derivation.test.ts`: `deriveVaultKey` →
  `nativeArgon2idRaw` (same native binding, same frozen vectors).
- `apps/services/api/tests/auth/kdf-validation.unit.test.ts`: the 4 `deriveVaultKey`
  tests are removed (the function no longer exists; the frozen-vector
  conformance in packages/crypto covers the native binding). The 2 AEAD tests
  use a random 32-byte key.
- `apps/services/api/tests/auth/{unlock,change-password}-security.test.ts`: the
  pass-through spies on the removed functions would be vacuous. They are
  replaced by "the barrel does not offer them" assertions. The static `src/`
  scan in unlock-security (no reference to them, no Argon2 import) is unchanged.

## Guard: `packages/crypto/tests/server-barrel-surface.test.ts` (16 tests)

1. Runtime export list of `src/index.ts` is exactly the reviewed one.
2. Each of the 12 removed runtime names is absent (one test per name).
3. `src/jwt.ts` and `src/vault.ts` are absent; `src/` contains only the reviewed modules.
4. No `src/` file imports native `argon2` or references a removed name in code.
5. `package.json` `exports` / `main` are unchanged (no subpath re-opens a module).

Mutation run: the mutants script in this directory, output in `mutants-output.txt`.
Each mutant brings one removed piece back. All 8 are killed, the control is green,
and `src/` + `package.json` are byte-identical to the backup after the restore.

## Local runs (agent host, branch tip)

- `pnpm -r typecheck`: crypto, api, web Done.
- `pnpm test:unit`: crypto 133 passed (master 150 = −15 vault.test −18 removed-function tests +16 guard),
  web 1070 passed, api 1406 passed.
- `pnpm test:integration`: web 50, api 1406, root 47 passed.
- `node scripts/qa/scan-test-data.mjs`: 0 findings.
- `gitleaks detect --log-opts="origin/master..HEAD"`: see the PR comment / card.

Not run locally: Playwright e2e (the browser conformance spec only imports the
vectors file, where just a comment changed). The CI `e2e` job covers it.

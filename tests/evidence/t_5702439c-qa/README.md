# QA review of PR #296 (t_5702439c): crypto server-barrel dead exports

Reviewer: qa, round 1 (artifact lens plus execution). Reviewed head: ed7c91a770fd254d9630c86add8bc0aa5606061c.
Everything ran on a local merge of that head onto origin/master f10b47d2aca5cd6f671a6b0c40431d51ba6d61a8 (merge commit a185d67), in a fresh clone. Node v22.23.5, the same major as CI.

## AC mapping
- AC1, delete jwt.ts: `packages/crypto/src/jwt.ts` is deleted. No caller is left anywhere in the repo. The only hits for `signAccessToken` are in the API's own `src/auth/jwt.ts`.
- AC2, derivation and vault.ts out of the public entry: `src/index.ts` now exports exactly ARGON2_BROWSER_VERSION, ARGON2_VERSION, KDF_PARAMS, encrypt and decrypt. The native Argon2id reference moved to `tests/helpers/` and its code is byte-equivalent. The conformance suite still recomputes the same frozen vectors.
- Architect decision ("test qui échoue s'ils reviennent"): `tests/server-barrel-surface.test.ts` adds 16 tests. Backend's 8 mutants are all killed. qa ran 8 independent mutants on top of those, listed below.
- No behaviour change: API src imports only KDF_PARAMS from the barrel (4 files). apps/web does not import the server barrel.

## Suites on the merge (suites.txt)
- pnpm install --frozen-lockfile: rc 0
- typecheck: crypto, api and web are all clean
- crypto unit: 133/133, which includes server-barrel-surface (16) and argon2id-conformance
- api full: 1406/1406 (58 files)
- lint (root): rc 0. It gives 3 warnings in apps/web, all pre-existing and unrelated.
- CI run 53278457759 on ed7c91a: conclusion success, 11/11 jobs. The unit job log shows `tests/server-barrel-surface.test.ts (16 tests)` and crypto `Tests 133 passed`, so the new spec does run in CI.

## qa independent mutants (qa-mutants-output.txt, qa-mutants-2-output.txt)
| id | mutant | result |
|---|---|---|
| Q1 | `export { nativeArgon2idRaw as deriveKey }` from the test helper, in src/index.ts | KILLED (export list) |
| Q2 | `createRequire(import.meta.url)('argon2')` + unexported serverKdf in src/aead.ts | SURVIVED (see follow-up t_03dc27f5) |
| Q3 | type-only `export interface KdfRegistrationRecord` re-added | SURVIVED, equivalent at runtime (types are erased, nothing can call it) |
| Q4 | `export default { kdf }` | KILLED (export list) |
| Q5a | helper argon2id -> argon2i | KILLED, 4 conformance/derivation tests fail |
| Q5b | helper ignores params.iterations | KILLED, 4 tests fail |
| Q6 | API change-password.ts static `import argon2 from 'argon2'` | killed by module resolution only (the api has no argon2 dependency). Rerun as Q6b |
| Q6b | API change-password.ts unused `import('argon2')` | SURVIVED. The api static scan matches only `from 'argon2'`. This is pre-existing code, follow-up t_03dc27f5 |
| Q7 | first run INVALID (`git show` rc 128, the fixture held an error message). Rerun as Q7b | n/a |
| Q7b | master jwt.ts restored as src/token.ts, not exported | KILLED (src listing + removed-name scan) |

Q2 and Q6b are contrived bypasses of a static regex. They do not affect the delivered behaviour, so they do not block. They are tracked on t_03dc27f5. The leftover `argon2` entry in crypto `dependencies` is tracked as an architect decision on t_b8b5bb66.

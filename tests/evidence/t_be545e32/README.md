# t_be545e32 — pin "token refresh keeps the session account context" (QA mutant Q3)

Base: `origin/master` e43ca85. Test-only change: no production file is modified.

## Spec

`apps/web/src/auth/sessionExtend.test.tsx`, new describe block
`SessionProvider.extend() — keeps the unlock context (t_be545e32)`:

- renders `SessionProvider` with `authenticatedTestSession()` plus a synthetic,
  non-extractable AES-GCM `CryptoKey` as `vaultKey`
- stubs `fetch` with the rotating `/auth/refresh` API already used in that file
- calls `extend()`, then asserts:
  - the refresh really happened (one POST with `refresh-1`; the tokens are now `access-2` / `refresh-2`; `active`)
  - `account` is unchanged: deep-equal to the fixture (identifier `test-user@example.test` and
    `wrappedVaultKey`), and the same object reference
  - `vaultKey` is the same `CryptoKey` instance (`Object.is`)
  - the session was not ended (still on `/screen`, no redirect to `/login`)

## Negative controls (each run on a mutated tree, then `git checkout -- SessionProvider.tsx`)

| Run           | Mutation                                                                            | Result                                                                         | Transcript                  |
| ------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------- |
| fix head      | none                                                                                | 4/4 pass                                                                       | `green-head.txt`            |
| Q3 (card)     | `account: account ?? prev.account` → `account ?? null` (`mutant-Q3-account.diff`)   | 1 failed / 3 passed: `expected null to deeply equal { …(2) }`                  | `red-mutant-Q3-account.txt` |
| extra         | `vaultKey: vaultKey ?? prev.vaultKey` → `vaultKey ?? null` (`mutant-vaultKey.diff`) | 1 failed / 3 passed: `expected null to be CryptoKey {…} // Object.is equality` | `red-mutant-vaultKey.txt`   |
| restored tree | none (`git status`: only the spec file and this folder changed)                     | 4/4 pass                                                                       | `green-restored.txt`        |

## Wider checks on the restored tree

- `apps/web` full suite (`pnpm test`): 59 files, 802/802 pass: `web-full-suite.txt`
- `apps/web` `pnpm typecheck`: exit 0: `typecheck.txt`
- eslint + prettier on the spec file: clean

## CI

CI job `unit` runs `pnpm test:unit`. The `apps/web` `test:unit` script runs vitest on everything
except `*.integration.test.*`, so `sessionExtend.test.tsx` is in it. The grep of the CI job log for the
spec file name is posted on the Kanban card after the PR run (not in this file: the run does not exist
yet when this file is committed).

Data: synthetic only (opaque placeholder tokens, `example.test` identifier, filler bytes, a key
generated in the test). Every request goes to the stub; nothing leaves the test.

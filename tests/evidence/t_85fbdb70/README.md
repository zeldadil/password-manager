# Evidence — t_85fbdb70 (BE-OPB-6 follow-up)

Base: `origin/master` 6cf1497. Branch: `backend/t_85fbdb70-lockout-pin-proof-strip`.
Every value in the specs is synthetic (random bytes, `*.example.test`). These files hold
no proof, secret or hash of one.

## Files

- `mutants.sh`: the negative controls. For each mutant the script backs up `src`, applies a
  `sed`, runs the target spec, and restores `src`. The final line checks that `src` matches the
  backup again.
- `mutants-branch.txt`: run on this branch (diff + vitest result per mutant).
- `mutants-master.txt`: the same script on a `git worktree` of `origin/master`. Only Q1 applies
  there, because the strip helper does not exist on master.

## AC1: lockout created by /auth/unlock is pinned at change-password

New spec in `apps/services/api/tests/auth/change-password.test.ts`:
*account locked by 5 wrong UNLOCKS → change-password with the CORRECT oldAuthProof gets the
generic 401; row unchanged*.

The spec asserts:

- 401 with the `{ error: "Invalid credentials" }` body, byte-identical to the 401 that unlock returns;
- the whole user row `toEqual` the locked snapshot (verifier_hash, server_salt, wrapped vault key,
  `failed_attempts` = 5, `locked_until`, `token_gen` = 0);
- the new proof does not unlock.

Results for QA mutant Q1 (`nowMs` → `nowMs + 16 * 60 * 1000` in change-password):

| tree   | result                                    |
|--------|-------------------------------------------|
| master | 33/33 pass: the mutant **survives**       |
| branch | 1 failed / 33 passed: the new spec **kills** it |

## AC2: proofs removed before any 400 (fix chosen, all three routes)

Fix: `src/auth/strip-proofs.ts` adds a route-level `onError` hook on `/auth/register`,
`/auth/unlock` and `/auth/change-password`. The hook deletes `authProof`, or
`oldAuthProof`/`newAuthProof`, from `request.body`. Fastify runs `onError` for every error on
the route (preValidation hook, `required` schema, handler) **before** the error handler and
before onSend/onResponse. The comment "not even on a 400" in change-password.ts has been
corrected to describe the two mechanisms.

The QA probe also found that the handler-raised 400 path on unlock and register left the proofs
in place (their handler validates before deleting). The new hook covers that path as well.

Spec: `apps/services/api/tests/auth/proof-strip-on-error.test.ts`. A root `onResponse` probe
records the keys of `request.body`. Each route is tested on 3 paths: preValidation (forbidden
field), schema (missing required field) and handler validator (wrong length), so 9 cases in
total. Each case asserts:

- no proof key is left;
- every non-proof key is still present (control on the probe itself);
- no proof value appears in the 400 body.

Before the fix (RED), 8 of the 9 cases failed. The change-password handler-400 case already
passed, because that handler deletes the proofs before it validates.

Negative controls on the branch (`mutants-branch.txt`):

| mutant | failing specs |
|--------|---------------|
| M2: change-password onError removed | 2 (preValidation, schema) |
| M3: unlock onError removed | 3 |
| M4: register onError removed | 3 |
| M5: change-password strips only oldAuthProof | 2 |
| M6: strip helper turned into a no-op | 8 |

All mutants were killed, and `src` was restored identical to the backup.

### Round 2 (QA r1, mutant QM8): error-handler stage pinned

QA r1 found that mutant QM8 survived. QM8 moves the strip hook from `onError` to `onSend` on all
three routes. The error handler then builds the 400 while the proofs are still on `request.body`,
and the onResponse probe cannot see that, because onSend runs before onResponse.

Fix (test only, `src` unchanged): `proof-strip-on-error.test.ts` now also wraps the app's own
ADR-004 error handler (`server.errorHandler`, re-installed via `setErrorHandler` in `beforeReady`)
with a recorder. The recorder stores the body keys, then delegates, so the 400 envelope stays the
same. Every one of the 9 cases now asserts, **at the error-handler stage**, that:

- the error handler ran;
- no proof key is left;
- every non-proof key is still present (probe control).

The onResponse assertions are unchanged. Re-installing the handler makes Fastify emit one
`FSTWRN004` "overriding an errorHandler" warning per test process. That is expected for this test
wrapper and has no effect on the result.

`mutants.sh` now starts with a clean control and adds QM8 (one sed on each of the 3 route
files). Results from `mutants-branch.txt`:

| run | target specs | result |
|-----|--------------|--------|
| CLEAN control | proof-strip-on-error + change-password | 44/44 pass |
| M6: strip helper turned into a no-op | proof-strip-on-error | 8 failed / 2 passed |
| QM8: onError → onSend on the 3 routes | proof-strip-on-error | **8 failed** / 2 passed |

Under QM8 every failure is at line 124 of the spec,
`expect(errorHandlerKeys).not.toContain(k)`, which is the new error-handler-stage assertion.
That covers the preValidation and schema cases on register, unlock and change-password, plus the
handler cases on register and unlock. The change-password handler-400 case still passes under
QM8, because that handler deletes the proofs itself before it validates. QA r1 had shown that
the onResponse probe alone stays green under QM8 (44/44). Q1 and M2–M5 are still killed.

## Suite

`apps/services/api`: `npx vitest run` → 43 files, 1067/1067 tests passed. `pnpm typecheck` is clean.
`scripts/qa/scan-test-data.mjs` reports 14 findings, the same as the master baseline. None of
them comes from a file this branch touches.

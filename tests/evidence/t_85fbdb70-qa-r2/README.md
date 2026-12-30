# QA review r2 — t_85fbdb70 / PR #199

Reviewed tree: `origin/master` 791e1301a761a2f0db5aac1f90ec418a81d73470 merged with PR head
769ae5d322af4c3516fbf0ef74687edd3a9015fc (local merge aef0aaa, clean). Node v22.23.5, pnpm 9.12.0.
Lens: execution (round 2). Everything below was re-run by QA; nothing is copied from the PR's evidence.

## Runs

- `full-suite.txt`: api vitest 43 files, 1067/1067, exit 0 (one expected FSTWRN004 warning from the
  spec's error-handler override).
- `typecheck.txt`: `pnpm typecheck` exit 0.
- `gitleaks.txt`: range `origin/master..PR head` and `tests/evidence/t_85fbdb70` (`--no-git`): no leaks found.
- `ci-grep.txt`: CI run 52736098817 on 769ae5d, 10/10 jobs success. The `unit` and `integration` job logs
  both run `tests/auth/proof-strip-on-error.test.ts (10 tests)` and `tests/auth/change-password.test.ts (34 tests)`.

## Mutants (`qa-mutants-r2.sh` → `qa-mutants-r2.txt`)

Only the PR's own specs are run (`change-password.test.ts`, `proof-strip-on-error.test.ts`) — no QA probe,
so every kill is credited to committed tests. `src` restored identical, `git status` empty at the end.

| Mutant | Result |
|---|---|
| CONTROL | 44/44 pass |
| Q1 change-password clock +16 min | KILLED, 1 failed (the AC1 spec "locked by 5 wrong UNLOCKS") |
| M2 / M3 / M4 onError removed per route | KILLED, only that route's cases (2 / 3 / 3) |
| M5 strip only oldAuthProof / QM7 strip only newAuthProof | KILLED (2 each) |
| M6 strip helper no-op | KILLED (8) |
| QM9 helper strips every key | KILLED (8, probe control at line 125) |
| **QM8 onError → onSend, all routes** (r1 survivor) | **KILLED (8), at line 124 = error-handler-stage assertion** |
| QM10 onError → onResponse, all routes | KILLED (8, line 124) |
| QM12 onError → preSerialization, all routes (new) | KILLED (8, line 124) |
| QM8a / QM8b / QM8c onError → onSend on ONE route (new, per route) | KILLED: 3 register / 3 unlock / 2 change-password cases, each only on its own route |

The r1 defect is closed: a strip moved to any hook after the error handler now fails CI on every route,
and each route has its own failing cases. The change-password handler-400 case stays green under QM8c
because that handler deletes the proofs itself before validating (expected, not a gap).

## Not decided by QA (architect)

- AC2 option A (fix all three routes with a route-level onError strip) — implementer's decision, awaiting
  architect confirmation.
- Residual: a future root-level `onError` hook would run before the route hooks and still see the proofs.
  None exists in `src/` today.

# QA review — t_b3c518e5 / PR #186 (BE-OPB-6, POST /auth/change-password)

Reviewer: qa profile, review run 2408, 2026-12-29. Independent review; qa wrote none of the reviewed code.
Not for merge: this branch (`qa/t_b3c518e5-review`) only carries review evidence.

## What was reviewed

- PR head `73b4455f4f19b6470ed1e349b67eef911ef668c5` (base e607256), merged locally onto
  `origin/master` `8e7c6dd4a8ba5cca659faec740356ebc4e10243f` (master moved by one docs-only commit).
- Node v22.23.4, pnpm 9.12.0 (`packageManager` pin), `pnpm install --frozen-lockfile` rc 0.
- Normative reference: ADR-008 on master (Part C §6, §8, §9; Part B §1–§6; Part A §3.2, §6).

## Results

| Check | Result | File |
|---|---|---|
| api typecheck (`tsc --noEmit`) on the merge | rc 0, no output | — |
| api full suite on the merge | 39 files, **929/929** passed | 01-api-full-suite-on-merge.txt |
| PR CI run 52610687997 (pull_request, head 73b4455) | success, 10 jobs + 11 checks SUCCESS; unit job log lists the 6 new/changed spec files (change-password 33, -security 8, token-gen 7, migration-be-opb6 11, token-gen.unit 25, change-password-body.unit 32) and api 929/929 | (GitHub job log) |
| Backend's `mutants.sh` re-run | **16/16 KILLED** (reproduces mutants-output.txt) | 02-backend-mutants-rerun.txt |
| QA decorrelated mutants Q1–Q11 (full api suite each) | **10/11 KILLED, Q1 SURVIVED**; 0 timeouts | 03-…, 04-… |
| QA probe P1/P2 (clean vs Q1) | P1 green clean, red under Q1 (`expected 200 to be 401`); P2 observation | 05-probe-output.txt |
| gitleaks on the PR range (e607256..73b4455) | no leaks found | — |

## Code reading (AC map)

- **AC1** — `change-password.ts` runs `verifyAuthProofTx` (A §3.2 steps 1–6, moved verbatim from
  `unlock.ts`; diff checked line by line) and the single B §4 UPDATE (verifier_secret, fresh 32-byte server_salt,
  HMAC verifier_hash, vault key triple, failed_attempts 0, locked_until NULL, token_gen + 1) inside ONE
  better-sqlite3 `db.transaction`. A failed proof returns `{ok:false}` so only the failure counter commits; any
  throw rolls back everything. Body = exactly the C §6 fields (strict base64, registration sizes, password-shaped
  keys rejected). salt / kdf_params untouched. 200 body = B §6, response schema strips everything else.
- **AC2** — migration 0004 `ALTER TABLE users ADD token_gen integer DEFAULT 0 NOT NULL` (additive). Access JWT
  carries `jti` + `token_gen`; refresh token `<token_gen>.<64 hex>`. `verifyJwtAuth` (every `/api/v1/*` via
  auth-guard, `/auth/status`, `/auth/lock`) and `/auth/refresh` require gen == current. No other token
  verification site exists (grep of `src/`). A token issued with a stale gen in a refresh/unlock race is rejected
  at its first use, so the race cannot resurrect a revoked generation.
- **AC3** — replay, old tokens, mid-transaction fault (two SQLite triggers, row snapshot equality incl. the
  rolled-back counter reset), newAuthProof absent from every DB cell and from a trace-level log capture of the
  200/401/400/500 paths: all present and mutation-backed (M1–M16, Q2–Q11).

## Findings (non-blocking → follow-up t_85fbdb70, backend, triage)

1. **Q1 survived.** Shifting the clock passed by change-password to `verifyAuthProofTx`
   (`nowMs + 16 min`, i.e. change-password ignores an active lockout) keeps 929/929 green: every existing lockout
   spec lets change-password write the lock itself, so the shifted clock is self-consistent. Probe P1 (5 wrong
   `/auth/unlock`, then change-password with the CORRECT old proof) returns 401 on the PR and **200 + token_gen 1**
   under Q1. Behaviour on the PR is correct (shared function, same `Date.now()`); the cross-route case is unpinned.
2. **Proofs stay on `request.body` after a preValidation 400.** P2: with a forbidden `newPassword` key the
   onResponse hook still sees `oldAuthProof` and `newAuthProof` (the handler, which deletes them, never runs). Not
   logged (the PR's log-capture spec covers this path). The code comment "not even on a 400" holds only for
   handler-raised 400s; unlock/register share the pattern.

## For architect (not a QA decision)

The three implementation choices flagged by backend in `tests/evidence/t_b3c518e5/README.md` (token_gen as a
refresh-token prefix instead of a column; strict equality instead of `<`; no bearer on change-password) need the
architect's explicit sign-off: the card body routes such points to architect. QA found no security regression in
any of them (the prefix is covered by the HMAC of the whole token; strict equality is stricter than B §5).

## Reproduce

From `apps/services/api` of a master + PR #186 merge: `python3 <dir>/qa-mutants.py [Q1 …]` and
`bash <dir>/probe.sh` (copies the probe spec in from `qa-probe-lockout.test.ts.txt` renamed to `.ts`, runs it clean
and under Q1, removes it, prints `git status --porcelain`).

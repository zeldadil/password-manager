# QA review — t_0e20920b (BE-OPB-2), PR #165

Reviewer: qa (review run 2342). Reviewed head: `ea967e33e6cc4bfa8561bb160921882d82071b48`
(branch `backend/t_0e20920b-verifier-columns`, base `origin/master` d0e53ff, merge-base check OK).
Toolchain: Node v22.23.4 (CI major), pnpm 9.12.0 via corepack shim (repo pin), `pnpm install --frozen-lockfile`.
Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` on master d0e53ff (A §4.2, C §9).

## Acceptance criteria → evidence

| AC | Check | Result |
|---|---|---|
| 1 | `0003_be_opb2_verifier_columns.sql` = exactly 3 `ALTER TABLE users ADD … blob NOT NULL` (verifier_secret, server_salt, verifier_hash); no DROP/retype/default; journal idx 3; `token_gen` absent (C §9) | pass (diff read; spec pins it; mutations M1/M2/M5/M6 red) |
| 2 | `schema.ts` declares `blob({mode:'buffer'}).notNull()` ×3; `drizzle-kit generate` → "No schema changes"; typecheck rc=0; removing the fields from the only `insert(users)` in src fails typecheck (M7) | pass |
| 2 | No backfill (A §4.2): previous-schema DB with rows → migration aborts, atomic rollback, clean after recreate | pass (spec, M3 red) |
| 3 | Empty DB + previous-schema DB (0000–0002 → 0003) migrate; existing API tests green; adapted files listed in PR body | pass — 61/61 migration specs, 635/635 API suite (×3 clean runs), build rc=0 |

## Files
- `run1.sh` → `typecheck.txt`, `build.txt`, `migration-tests.txt`, `api-full.txt`, `drizzle-generate.txt`
- `mut.sh` → `mutations.txt` (M0 control + M1–M8); `m8.sh` → `mutation-m8-rerun.txt`
- `gitleaks.txt` (range `origin/master..HEAD`: no leaks), `scan-test-data.txt` (14 findings = master baseline 14; the
  only hit in a touched file is the pre-existing `fk.to` ccTLD false positive at `migration.test.ts` line 70, outside the diff)

## Mutation results (each must turn a spec red)
M1 drop verifier_hash ALTER → 6 red · M2 DEFAULT x'00' → 5 red · M3 verifier_secret nullable (SQL+schema) → 6 red ·
M4 schema-only nullable verifierHash → 1 red · M5 extra DROP COLUMN → 6 red · M6 server_salt retyped text → 3 red ·
M7 filler fields removed from register.ts → typecheck TS2769.
M8 (register.ts `verifierHash` filler zeroed) stays green on an isolated re-run (635/635): no spec pins the randomness
of the transitional filler. The first M8 run showed 3 failures; all were `Test timed out in 5000ms` in Argon2-heavy
suites (folders, resources, fullflow) under load, not related to the mutation — reproduced green in `mutation-m8-rerun.txt`.

## CI
Run 52523152990 (`pull_request`, head_sha ea967e3, conclusion success), 10/10 checks green. The `unit` job log
(job 162497626533, sha256 93a01a657db28fba62299373db423125bb95a89bf4a95d39efc66621957c7472, not committed) contains
`✓ tests/migration-be-opb2.test.ts (18 tests)` — the new spec runs in CI.

## Caveat for architect (not a defect)
`src/auth/register.ts` writes three independent `randomBytes(32)` into the new NOT NULL columns as a transitional,
fail-closed filler until BE-OPB-3 (t_d3d7ac3d) replaces the route with the A §2.1/§2.2 body. It is not a cryptographic
construction (no derivation, nothing logged), no pm-v1 proof can match it, and nothing reads the columns yet. It is an
interim behaviour ADR-008 does not specify, so it needs architect's explicit acceptance at merge. Dev databases that
still hold legacy test accounts must be emptied before `pnpm migrate` (documented in the PR).

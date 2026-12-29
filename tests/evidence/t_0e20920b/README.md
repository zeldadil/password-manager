# Evidence — t_0e20920b (BE-OPB-2): additive migration users.verifier_secret / server_salt / verifier_hash

Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` (master d0e53ff), Part A §4.2;
Part C §9 confirms `token_gen` is **not** part of this migration (it ships with password change).

All outputs below were produced on branch `backend/t_0e20920b-verifier-columns` (base master d0e53ff),
Node 22, pnpm `--frozen-lockfile`, on the agent host.

| File | Command (from `apps/services/api` unless noted) | Result |
|---|---|---|
| `typecheck.txt` | `pnpm typecheck` | exit 0 |
| `migration-tests.txt` | `npx vitest run --reporter=verbose tests/migration-be-opb2.test.ts tests/migration.test.ts` | 61/61 pass (18 new) |
| `api-full-suite.txt` | `npx vitest run` | 28 files, 635/635 pass (master baseline 617 + 18 new) |
| `build.txt` | `pnpm build` | exit 0 |
| `scan-test-data.txt` | repo root: `node scripts/qa/scan-test-data.mjs` | 14 findings = master baseline 14 (pre-existing, e.g. `tests/e2e/smoke.spec.ts` `test.info`); 0 added |
| `gitleaks.txt` | repo root: `gitleaks detect --source . --log-opts="origin/master..HEAD" --redact` | see file |

## Acceptance criteria mapping

1. **Migration (BE-001a system, drizzle-kit generate)** — `migrations/0003_be_opb2_verifier_columns.sql` is exactly
   three `ALTER TABLE users ADD … blob NOT NULL` statements. Tests assert the exact statement list and the absence of
   DROP / RENAME / CREATE TABLE / UPDATE / DEFAULT, and that every pre-existing `users` column is preserved
   verbatim (`PRAGMA table_info` before/after equality) and every other table/index is untouched (`sqlite_master`).
2. **schema.ts + types aligned** — `verifierSecret`, `serverSalt`, `verifierHash` as `blob({mode:'buffer'}).notNull()`;
   Drizzle insert types now require them (typecheck forced the fixture updates listed below). Round-trip test checks
   32-byte buffers come back byte-exact. No backfill.
3. **Migration passes on an empty DB and on a previous-schema DB** — both covered (integration), plus idempotence
   and fresh-vs-upgraded schema equality.

## Documented consequence of "no backfill" (A §4.2)

On a previous-schema DB that still **contains user rows**, SQLite refuses `ADD COLUMN … NOT NULL` without default
(`Cannot add a NOT NULL column with default value NULL`). The test proves the Drizzle migrator rolls back atomically
(still 3 migrations applied, schema and row unchanged) and that the remedy — recreate test accounts — then migrates
cleanly. Dev databases with old test accounts must be wiped before `pnpm migrate`.

## Existing tests adapted (criterion 3)

- `tests/migration.test.ts` — journal now has 4 entries; users column list includes the three new columns.
- `tests/auth/lock-unit.test.ts`, `tests/auth/refresh-unit.test.ts`, `tests/permissions.test.ts` — direct
  `db.insert(users)` fixtures now supply the three columns as fixed-pattern synthetic 32-byte buffers.

## Transitional code (flagged for review)

`src/auth/register.ts` (legacy master-password route, replaced by BE-OPB-3 / t_d3d7ac3d) must now fill the three
NOT NULL columns but has no client `authProof`/`verifierSecret`. It writes independent `randomBytes(32)` values:
fail-closed filler (no pm-v1 proof can match), explicitly **not** the A §2.2 construction. No secret is logged.

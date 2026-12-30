# Evidence — t_86bf8a0d: default order of GET /api/v1/resources

Defect (found by qa in QA-002d, `t_0c22d797`): the list query had no `ORDER BY`. SQLite served it through
`uq_resources_vault_secret_iv (vault_id, secret_iv)`, so the vault list came back in random-IV order and a row moved
after every password edit (fresh IV, ADR-010 §2).

Architect decision (card comment, delegated by Adil): default order = `name COLLATE NOCASE ASC, id ASC`, with or
without filters. No sort parameter.

## Change

- `apps/services/api/src/routes/resources.ts` — list handler:
  ``orderBy: [sql`${resources.name} COLLATE NOCASE ASC`, asc(resources.id)]``.
- `architecture/adr/ADR-004-api-contract.yaml` (`listResources`) documents the order; `apps/services/api/openapi.json`
  regenerated with `pnpm build:openapi` (no other diff).
- `apps/services/api/tests/resources-list-order.test.ts` — integration test (real server, migrated SQLite).

## Acceptance criteria

| AC | Evidence |
| --- | --- |
| 1. ORDER BY with and without filters | tests `AC1: unfiltered`, `filter[search]=b` / `=w`, `filter[tag]`, `include_deleted=true` |
| 2. ADR-004 + openapi.json document it | diff of both files; test `AC2` reads the served `/openapi.json` |
| 3. out-of-order creation, case-only names, PATCH stability, page by page | tests `AC3: per_page=1/2/4`, `per_page=2 with filter[tag]`, `unchanged after every secret is re-encrypted` |
| 3. negative control | the mutants script in this directory, output in `mutants-output.txt`: 7/7 mutants killed, 3/3 runs each |

Fixture design: IVs are constructed so the IV index order is the exact reverse of the creation order, and the
pairs that tie on `name COLLATE NOCASE` (`alpha`/`ALPHA`, `beta`/`Beta`, two `twin`) have fixed ids, so an IV-ordered
scan returns each pair in the wrong order. The PATCH round then flips the IV order; the list must not change.

## Query plan

`probe-query-plan-output.txt` (from the probe script in this directory): before, `SEARCH … USING INDEX
uq_resources_vault_secret_iv`; after, the same search plus `USE TEMP B-TREE FOR ORDER BY`. The sort covers one
vault's rows only; no new index in this card (a `(vault_id, name COLLATE NOCASE, id)` index would be a separate
migration if a vault ever grows large enough to matter).

## Notes

- `COLLATE NOCASE` folds ASCII A–Z only (SQLite built-in); non-ASCII letters sort by code point. Stated in ADR-004.
- `tests/e2e/web/visual.spec.ts` (`normalizeListOrder`) is on the QA-002d branch, not on master: with this fix it
  sorts by name, which matches the API order except for ties and non-ASCII case. It is left to qa to drop or keep it.

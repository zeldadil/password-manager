# QA review r1 — t_86bf8a0d / PR #224 (default order of GET /api/v1/resources)

Reviewer: qa (independent review; backend wrote the code). Round 1, artifact lens + execution.

- Reviewed head: `ee3ce28d3a2f77fa6411d40ff91b7400b2e8df7a` (PR #224, `fix/t_86bf8a0d-resources-default-order`)
- Base: `origin/master` = `f6a5aa300b8f00a262d43fe49b91d09cb6abf6f2` = merge-base (merge onto fresh master is a fast-forward)
- Toolchain: node v22.23.4 (CI major), pnpm 9.12.0 (repo pin), `pnpm install --frozen-lockfile` exit 0

## Acceptance criteria (architect decision on the card) → evidence

| AC | Evidence (reproduced by qa) | Result |
|---|---|---|
| 1. `ORDER BY name COLLATE NOCASE, id` with and without filters | Diff: single `findMany` of the list handler gains `orderBy: [sql\`${resources.name} COLLATE NOCASE ASC\`, asc(resources.id)]`; it is the only resources list query in `src/routes`. Specs cover no filter, filter[search] (b, w), filter[tag], include_deleted. Per-branch mutants Q4–Q7, Q9 (ORDER BY dropped for one branch only) each killed by the spec named for that branch. | pass |
| 2. ADR-004 + openapi.json document the order | ADR-004 `listResources` description + 200 description updated; `node scripts/generate-openapi.mjs` regenerates `openapi.json` with no diff (in sync). D1 (paragraph removed from served spec) killed by the AC2 spec. | pass |
| 3. Integration test: out-of-order creation, case-only names, order + stability after secret PATCH, page by page; negative control | `tests/resources-list-order.test.ts` 14/14. IVs constructed in reverse creation order; tie pairs alpha/ALPHA, beta/Beta, twin/twin have fixed ids so IV order breaks every tie. `_under` separates NOCASE from an upper-fold (Q1 killed). Pages walked at per_page 1/2/4 and 2+tag; JS sort-within-page mutant Q3 killed by the page walks. PATCH round flips IV order; order and pages identical. Backend's 7 mutants re-run: 7/7 killed. | pass |

## Runs

- `npx vitest run tests/resources-list-order.test.ts` → 14 passed (14)
- api full suite `npx vitest run` → Test Files 49 passed (49), Tests 1269 passed (1269) — matches the handoff
- `npx tsc --noEmit` (api) → exit 0
- `gitleaks detect --redact --log-opts=origin/master..pr224` → no leaks found
- backend `mutants.sh` re-run (1 run each) → M1–M7 killed 1/1, src restored OK
- qa mutants (`qa-mutants.py`, 3 runs each) → Q1, Q3–Q9, D1 killed 3/3; Q2 survived 0/3 (see below); `git status --porcelain` CLEAN after
- CI run 52784065195 (event pull_request, headSha ee3ce28…, conclusion success): integration job log shows `✓ tests/resources-list-order.test.ts (14 tests)` and api `Tests 1269 passed (1269)`, so the new spec runs in CI.

## Surviving mutant

- Q2 `lower(name)` instead of `name COLLATE NOCASE`: equivalent. SQLite's built-in `lower()` (no ICU) and the NOCASE collation both fold ASCII A–Z only, so the two orders are identical for every input. Not a gap.

## Bounded caveats (non-blocking)

- Query plan: still the IV-index search plus `USE TEMP B-TREE FOR ORDER BY` (sort per request). Fine at personal-vault sizes; an index is out of scope per the architect decision.
- `prettier --check` flags the touched files, but master's copies of the same files are already flagged and the api `lint` script is non-blocking (`|| true`); CI lint-typecheck green. Pre-existing, not introduced here.
- `tests/e2e/web/visual.spec.ts normalizeListOrder` lives on the QA-002d branch (t_0c22d797), not on master; it sorts by name, which matches the API for the unique names the visual fixtures use. qa will drop or keep it on that branch; nothing to do in this PR.
- No security impact: the ORDER BY is static SQL (no user input), and `name` is already plaintext server-side metadata.

## Files in this directory

- `qa-mutants.py` — reviewer harness (exact-one anchor replace, restore asserted)
- `qa-mutants-output.txt` — its transcript
- `backend-mutants-rerun.txt` — re-run of the PR's own `mutants.sh`
- `api-full-summary.txt`, `typecheck.txt` — full api suite summary, typecheck exit
- `ci-integration-excerpt.txt` — lines from CI job 163380522268 log

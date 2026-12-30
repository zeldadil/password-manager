# QA review — t_f6aa420f / PR #219 (round 1, artifact lens)

- Reviewer: qa (run 2534), 2026-12-30.
- Reviewed head: PR #219 `105e1f698a05777cad730436c86812fe3276b6cf`, merged locally onto `origin/master`
  `b58b858163e613fc19d089aca4edfa40a7be9208` (merge `5344aef`, no conflict; master moved only by a docs commit).
- Toolchain: Node v22.23.4, `pnpm install --frozen-lockfile`.

## Cold read of the diff

- `query-parse.ts` and `packages/shared/src/query.ts`: `parseFilters` no longer trims the whole clause, and
  the `tag` branch returns `rest` verbatim. Field, operator, operator-field value and search term are still
  trimmed inside `tryParseOneFilter`, so non-tag behaviour is unchanged. The leading-whitespace edge
  (`" :x"`) still returns null, as before. `FilterClause.raw` is now untrimmed; nothing in `src/` reads `.raw`.
- `parseTagFilter` in the route does not trim, and its regex is anchored, so a padded value gives 400.
- ADR-004 FilterTag + ListResources 400 say "never trimmed". Running
  `node apps/services/api/scripts/generate-openapi.mjs` on the merge leaves `git status` empty, so
  `openapi.json` matches the ADR.
- The trailing `ORIGINAL.` lines in FilterTag/FilterSearch follow the ADR's provenance convention (line 37);
  not a defect.
- The pagination spec uses a dedicated vault with two disjoint tags P (2) and Q (3) covering every row.
  Under a post-pagination filter, the P walk passes only when the scan starts with both P rows, and the Q walk
  only when it starts with the Q rows. Both cannot hold, so at least one test fails for any scan order.

## Execution (merge of master + PR)

- api suite: Test Files 48 passed, Tests 1255 passed. `pnpm -r typecheck`: api + web done, clean.
- gitleaks (repo config, git mode, `origin/master..pr219`): no leaks found.
- PR checks: all 11 listed checks pass (run 52770542852 + Semgrep). The unit job log
  (`gh api .../jobs/163334089102/logs`, sha256 `1f0fdf8f332c0596cf99698cc44e7c66fc0eeb8cdaff48d3b4f4460d8187aecc`)
  shows `query.test.ts (78)`, `resources-filter-tag.test.ts (39)` and `resources-helpers.test.ts (28)` ran in CI.

## Independent mutants (`qa_mutants.py`, transcript `qa-mutants-output.txt`)

A mutant is counted KILLED only when a failing test is one that pins the mutated behaviour and no timeout
occurred. Controls before and after: 145/145 passed. All mutated files restored (`git status` clean).

| Mutant | Result |
|---|---|
| Q1 post-pagination filter (verbatim attachment 385), 10 runs with fresh random ids | 10/10 KILLED |
| Q1-Pfirst: Q1 + scan forced to P rows first (`orderBy name asc`) | KILLED: the P walk passes, the Q walks fail |
| Q1-Qfirst: Q1 + scan forced to Q rows first (`orderBy name desc`) | KILLED: the Q walks pass, the P walk fails |
| M1 api parseFilters string form trimmed again | KILLED (unit string form + mirror parity) |
| M2 api parseFilters object form value trimmed again | KILLED (unit object form both sides + tab, parity) |
| M3 search term no longer trimmed | KILLED (incl. integration "filter[search] is unchanged") |
| M4 operator-field value no longer trimmed | KILLED |
| M5 field name no longer trimmed | KILLED |
| M6 shared mirror only, object form trimmed | KILLED (parity) |
| M7 shared mirror only, string form trimmed | KILLED (parity) |

The two forced-order mutants are the adversarial cases behind "whatever the row order". They show that each
walk catches exactly the order the other one misses. Together with the implementer's N1–N5 (re-read, consistent
with M1–M7), every trim site has a test that fails when the trim comes back.

## Bounded caveat (non-blocking)

M2 is killed by the unit tests only: the integration padded-id cases do not reach the object-form branch of
`parseFilters` (the route apparently passes `tag:<value>` strings). The branch is pinned at unit level, which
is enough for this AC.

## AC mapping

1. AC1 — deterministic: proved by construction, 10/10 random-order kills, and both adversarial orders killed.
2. AC2 — no trim (architect decision), ADR-004 + openapi.json agree (regeneration leaves no diff), tests pin it,
   negative controls N1–N5 (implementer) + M1–M7 (QA) all killed.
3. AC3 — branch `backend/t_f6aa420f-filter-tag-determinism-no-trim`, PR body opens with `Closes t_f6aa420f`,
   PR OPEN / MERGEABLE / CLEAN, not merged (architect merges).

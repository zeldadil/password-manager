# t_f6aa420f: filter[tag] pagination spec made deterministic + no trim on filter[tag]

Follow-up of the QA review of t_6c134a63 / PR #214 (QA report = attachment 384 on t_6c134a63).

## Change

- `apps/services/api/tests/resources-filter-tag.test.ts`: the "applies the tag filter before pagination"
  spec is replaced by a describe block on a dedicated vault (user C). Its 5 resources are split between two
  **disjoint** tags, P (2 rows) and Q (3 rows). For each tag, a `per_page=1` walk must give one row on each of pages
  1..n, then an empty page. A `per_page=2` walk over Q is also checked.
  - Why this is order-independent: under the "filter AFTER pagination" bug, page k holds row k of the
    unfiltered vault scan, kept only if it carries the tag. The P walk passes only if the scan starts with
    P's 2 rows. The Q walk passes only if the same scan starts with Q's 3 rows. Both can't be true at once, so at
    least one spec fails for every row order.
- filter[tag] value is **no longer trimmed**. This follows the architect decision on the card: ADR-004 already
  says "anything else gives 400". Changed in both `src/middleware/query-parse.ts` and its mirror
  `packages/shared/src/query.ts`:
  - `parseFilters` now collects clauses verbatim. Whitespace-only entries are still skipped. The other components
    (field, operator, value of other fields, the search term) are still trimmed in `tryParseOneFilter`, so
    `filter[search]` behaves exactly as before.
  - The `tag` branch returns `value: rest` (it used to return `rest.trim()`).
  - So `filter[tag]=%20<uuid>%20` now reaches `parseTagFilter` padded and gets 400 on `/filter[tag]`.
- ADR-004 `FilterTag` and the ListResources 400 description now say the value is taken verbatim and never
  trimmed. `openapi.json` was regenerated with `node scripts/generate-openapi.mjs`.
- Tests that pin the chosen behaviour:
  - Integration: 6 padded variants (`%20…%20`, trailing, leading, `+…+`, tab, array form) of a **real** tag id
    of the caller all give 400 on `/filter[tag]`. The unpadded id is the positive control. A padded
    `filter[search]` is still trimmed (unchanged behaviour). The served openapi says "never trimmed".
  - Unit (`query.test.ts`): the parser keeps padded tag values verbatim (array/string/object form, tab). `raw`
    is un-trimmed. Search and operator fields are still trimmed. A mirror-parity test checks that
    `parseFilters` and `tryParseOneFilter` are byte-identical in `packages/shared/src/query.ts`; that package has
    no test runner of its own.
  - Unit (`resources-helpers.test.ts`): `parseTagFilter` refuses values with a trailing space, padding on both
    sides, or a trailing newline.
  - The old unit test "parses array-form filter[]=tag:<id> the same way, trimmed" pinned the trim. It was
    rewritten.

## Proof

All outputs below are real runs on the agent host, Node 22, pnpm 9.12, fresh clone.

- `mutants-output.txt` (branch HEAD): the mutants script in this directory (Python, exact-one-match
  replacements, file bytes restored after each run).
  - **Q1** is QA's "post-pagination filter" mutant, copied verbatim from attachment 385. It was run 10 times, each
    run with fresh random resource ids: **10/10 KILLED**.
  - **N1** api parser trims the tag value again: KILLED (13 failed).
  - **N2** parseFilters trims each array-form clause again: KILLED (6 failed).
  - **N3** route trims the value before validating it: KILLED (10 failed).
  - **N4** shared mirror only trims again: KILLED by the parity test.
  - **N5** api parser fully back to master (both trims): KILLED (14 failed).
  - Mutated files restored OK. Unmutated control: 145 passed.
- `master-q1-output.txt`: the same Q1 mutant run 20 times against `origin/master` (old spec, in a throwaway
  `git worktree`): **15/20 killed, 5/20 SURVIVED** (runs 2, 6, 10, 11, 18 — all 122 tests green). That is the
  order-dependence QA reported, now gone on the branch.

Checks on the branch:

- `pnpm -r typecheck` is clean.
- The api suite passes: 48 files, 1255 tests.
- gitleaks on `origin/master..HEAD`: no leaks.
- markdownlint-cli2@0.14.0: 0 errors.
- `scan-test-data.mjs` reports 16 findings. All of them are in files this branch does not touch (security.test,
  be001h, migration, openapi, PasswordGeneratorPanel, crypto vault, e2e smoke/csp). There are no findings in any
  changed file.

## Rerun

```text
python3 tests/evidence/t_f6aa420f/mutants.py "$PWD" "$PWD/out.txt"                       # branch: Q1 x10 + N1..N5
python3 tests/evidence/t_f6aa420f/mutants.py <master-worktree> <abs-out> --q1-runs 20 --only-q1
```

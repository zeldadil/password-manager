# Evidence — t_6c134a63: GET /api/v1/resources supports `filter[tag]=<tagId>`

Branch `backend/t_6c134a63-resources-filter-tag`. Every result below comes from real runs on the agent
host, on 2026-12-30.

## What changed

- `apps/services/api/src/middleware/query-parse.ts` and its mirror `packages/shared/src/query.ts`: `tag` is
  now a virtual filter field, like `search`. `filter[tag]=<id>` and `filter[]=tag:<id>` become a clause
  `{ field: 'tag', operator: 'eq', value }`. The parser keeps an empty value (it does not drop it), so the
  route can refuse it. On master the clause was silently dropped, because it had no operator.
- `apps/services/api/src/routes/resources.ts`:
  - `parseTagFilter` returns a 400 on `/filter[tag]` when the value is not a canonical lowercase UUID v4.
    This covers an empty value too, and the case where more than one tag clause is sent. The error
    message is fixed and never echoes the submitted value.
  - `buildTagCondition` adds `resources.id IN (SELECT resource_id FROM resource_tags JOIN tags … WHERE
    tag_id = ? AND tags.vault_id = <caller vault> AND tags.deleted_at IS NULL)`. The condition is ANDed
    with the vault scope and with `filter[search]`, and it applies before pagination.
- `architecture/adr/ADR-004-api-contract.yaml` adds the `FilterSearch` and `FilterTag` parameters to
  `listResources`, with the UUID v4 pattern, plus a `400` response. `apps/services/api/openapi.json` is
  regenerated from it with `pnpm build:openapi`.

## Design decisions to review (architect)

1. **One tag per request.** Several `filter[tag]` clauses give a 400. The card asks for a single tag.
   Picking AND or OR for several tags would be a contract decision, and this card does not make it.
2. **Canonical lowercase UUID v4 only** (the `UUID_V4_CANONICAL` regex already used for resource ids,
   ADR-010 §5). Tag ids are always created with `crypto.randomUUID()`, so an uppercase id gives a 400.
   The server does not normalize it.
3. **Another user's tag, an unknown id and a soft-deleted tag** all return the same `200` with
   `data: []`. The test removes `header.id` and `servertime` from both envelopes and compares the rest.

## Tests (AC3)

`apps/services/api/tests/resources-filter-tag.test.ts` is an integration suite (real Fastify, migrated
SQLite, tags and resources created through the API). It has 28 tests:

| Group | Cases |
| --- | --- |
| Filter alone | bracket form, array form, `tagIds` contain the tag, unused tag gives `[]`, soft-deleted tag gives `[]`, filter applied before pagination |
| Combined with search | AND (2 tags × "git"), search matching only untagged resources gives `[]`, both filters in array form |
| Foreign tag | positive control (owner B sees it), A gets `[]` (alone and with a search), same envelope as an unknown id |
| Malformed | 7 bad values (not a uuid, empty, uppercase, trailing junk, no dashes, SQL-looking, v1) give 400 on `/filter[tag]`; array form; with a valid search; repeated tag; no echo of the value; 401 comes before validation |
| Defense in depth | a junction row planted from A's resource to B's tag gives `[]`; a soft-deleted tag whose junction rows were planted back gives `[]` |
| Contract | `/openapi.json` `listResources` documents `filter[tag]` (with a pattern matching the route), `filter[search]` and a `400` |

Unit tests: `tests/query.test.ts` gets 5 parser cases and `tests/resources-helpers.test.ts` gets 10
`parseTagFilter` cases.

RED first: on the unmodified code the new integration file had 20 failures.

### Negative control (mutants)

The mutants script is `mutants.sh` in this folder, and its full output is in `mutants-output.txt`. It was
run against the working tree before the commit; the `HEAD` it prints is the base commit. It changes
`src/` with `sed`, runs the 3 test files (122 tests), and then restores `src/`. The restore was checked
with `diff -r`: OK.

| Mutant | Result |
| --- | --- |
| M1 filter ignored (tag condition never pushed) — **the card's control** | KILLED, 11 failed |
| M2 UUID check removed | KILLED, 17 failed |
| M3 search dropped when a tag is present | KILLED, 3 failed |
| M4 `tags.vault_id` guard removed | KILLED, 1 failed |
| M5 `tags.deleted_at` guard removed | KILLED, 1 failed |
| M6 repeated tag filters accepted | KILLED, 2 failed |
| M7 parser drops an empty tag value | KILLED, 2 failed |
| M8 parser has no `tag` field (master behaviour) | KILLED, 27 failed |

Without any mutant, all 122 tests pass.

## Checks

- `apps/services/api`: `npx vitest run` gives 48 files and 1232 tests, all passing. `pnpm typecheck` and
  `pnpm build` are clean.
- `pnpm -r typecheck` (crypto, api, web) is clean.
- `node scripts/qa/scan-test-data.mjs` reports 14 findings, the same as master; this change adds none.
- The gitleaks and markdownlint results are recorded in the PR body.

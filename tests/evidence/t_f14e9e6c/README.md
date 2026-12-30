# Evidence — t_f14e9e6c (Tags screen: stale resource list; "Add tags" replaced existing tags)

Raw logs of the runs made for this card, ANSI codes stripped and the workspace path removed.
Each run is listed with the code it ran against.

| File | Command | Code under test | Result |
|---|---|---|---|
| `01-unit-red-new-tests-old-code.txt` | `vitest run src/pages/TagsPage.test.tsx -t t_f14e9e6c` | master `TagsPage.tsx`, first draft of the 3 new tests | 2 failed, 1 passed: `expected '' to contain 'Work'` (stale list); `expected [ { id: 'r1', tagIds: [ 't2' ] } ]` (the second tag replaced the first, which confirms defect 2) |
| `02-unit-red-rewritten-suite-old-code.txt` | `vitest run src/pages/TagsPage.test.tsx` | master `TagsPage.tsx`, final test file | 3 failed / 14 passed (remove-tag re-read, assigned tag shown, second tag keeps the first) |
| `03-unit-green-tagspage.txt` | `vitest run src/pages/TagsPage.test.tsx` | fix (before the `useMemo` tidy-up) | 17 passed |
| `04-e2e-red-old-code.txt` | `playwright test --project=web-chromium tests/e2e/web/tags.spec.ts` | master `TagsPage.tsx`, new spec | 2 failed (both new/un-pinned tests), 2 passed, 1 skipped (fixme) |
| `05-e2e-tags-3-browsers.txt` | same spec, `web-chromium` + `web-firefox` + `web-webkit` | fix (before the `useMemo` tidy-up) | chromium 4/4, firefox 4/4. **WebKit not run**: `browserType.launch: Host system is missing dependencies` on this host, so it is environmental and unrelated to the change |
| `06-web-unit-full.txt` | `pnpm test` (apps/web) | final code | 53 files, 725 tests passed |
| `07-e2e-web-chromium-full.txt` | `playwright test --project=web-chromium` | final code | 13 passed, 1 skipped. The ✘ on `session-expiry … warning banner` is its `test.fail()` pin for t_e74cfcda (expected failure, exit 0) |
| `08-e2e-tags-firefox.txt` | `playwright test --project=web-firefox tests/e2e/web/tags.spec.ts` | final code | 4 passed, 1 skipped |

The following also ran on the final code (output not kept as files): `pnpm typecheck` exit 0, and `eslint` + `prettier --check` on
both TagsPage files exit 0. The full `pnpm lint` run (before the tidy-up) gave 0 errors, and its only TagsPage warning
was the pre-existing `tags` exhaustive-deps one, which the `useMemo` removes. `pnpm test:a11y` (also before the
tidy-up): 24 passed.

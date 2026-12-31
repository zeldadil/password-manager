# t_343ace83 — pin the Tags screen's refetch after a committed-but-500 tag PATCH

Test-only change. `apps/web/src/pages/TagsPage.tsx` is not modified.

## Spec added

`apps/web/src/pages/TagsPage.test.tsx`, in the describe block
"no edit acts on a tag list from before the last PATCH (t_f14e9e6c r2)":
`re-reads the server after a PATCH that was committed but answered 500 (t_343ace83)`.

How the spec works: the stateful fake server applies the first `PATCH /resources/r1 {tagIds:['t1']}`, then the
reply is replaced by a real `Response` with status 500. The spec then checks four things:

- the server holds `['t1']`;
- the "Tags for GitHub" list shows **Work** after the failure, which only happens if the screen re-read the server;
- the next add ("Personal") sends `{tagIds:['t1','t2']}`;
- the server ends with `['t1','t2']`.

This follows QA probe P2 (`tests/evidence/t_f14e9e6c/qa-review-r2/qa-probe-r2-tail.tsx` on branch
`qa/evidence-tags-cache-r2`).

## RED / GREEN

| Run   | Code                                                                                               | Result                                                                         | Transcript               |
| ----- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------ |
| GREEN | master `e648b92` + new spec                                                                        | 23/23 pass                                                                     | `green-current-code.txt` |
| RED   | same, with mutant Q5 applied (`mutant-q5.diff`: `if (!_e) await queryClient.invalidateQueries(…)`) | 1 failed / 22 passed. Only the new spec fails: `expected '' to contain 'Work'` | `red-mutant-q5.txt`      |

The mutant was reverted after the RED run (`git checkout -- apps/web/src/pages/TagsPage.tsx`). `git status` showed
only the test file and this evidence folder.

## Other lanes (on the reverted tree)

- `pnpm typecheck`: pass (`typecheck.txt`)
- `pnpm lint`: pass (`lint.txt`)
- `pnpm test`: 63 files, 841/841 pass (`web-unit-full.txt`)
- `prettier --check` on the test file: clean
- `scripts/qa/scan-test-data.mjs`: 18 findings on master and 18 on the branch. None are in the files this change
  touches.

Not run: the integration, a11y and Playwright lanes. Only a unit test file changed, and no app code. CI runs them.

# Evidence — t_30981437 (QA-002a.2: E2E create/edit journeys through the resource form)

Spec: `tests/e2e/web/resource-form.spec.ts`. Helper: `readResourceSecret` in `tests/e2e/web/support/api.ts`.
PR: <https://github.com/zeldadil/password-manager/pull/205>.

## Criterion 1 — journeys on the harness

| Test | Journey |
|---|---|
| `resource-form.spec.ts:81` | register → unlock → create (form) → search → edit (metadata only) → edit (new password) → lock → unlock → view secret |
| `resource-form.spec.ts:234` | create with an empty password refused on the field, nothing sent; then created |
| `resource-form.spec.ts:282` | generator (panel embedded in the form, length 32) → Fill form → create → lock → unlock → Reveal |

## Criterion 2 — read-back and empty password

- Each secret the form stores is read back twice: by Reveal after a fresh unlock (browser decryption) and by
  `seed.readResourceSecret` (GET through the API, `decryptResourceSecret` under the session's own vault key, AAD =
  resource id). A metadata-only edit keeps the stored secret; an edit with a new password replaces it.
- Empty password at create: `aria-invalid="true"`, accessible description "Enter a password, or generate one.", focus
  on the field, no POST/PATCH to `/api/v1/resources`, and the API list stays empty.

## Criterion 3 — the CI `e2e` job runs them; a negative control turns it red

- Green: CI run 52742862523 on `a6b7fac` (PR #205 branch). The `e2e` job ran the 3 tests in `web-chromium`,
  `web-firefox`, `web-webkit`: 66 passed, 3 skipped (tag-filter fixme). Excerpt: `ci-green-52742862523-excerpt.txt`.
- Red (negative control): CI run 52742899691 on `95b03e6` (draft PR #206, closed, branch deleted, the commit is kept
  as `refs/pull/206/head`). The only change from `a6b7fac`: line 144 inverted
  (`expect(stored.plaintext).not.toBe(created.pw)`). The `e2e` job failed: 3 failed (that test in all three engines),
  63 passed, 3 skipped; every other job green. Excerpt: `ci-red-negative-control-52742899691-excerpt.txt`.
- Local mutations (web-chromium, Node 22.23.4), one per journey: create read-back, empty-password field message,
  generator Reveal. Each inverted assertion fails its test (exit 1); the unmutated baseline passes 3/3.
  `local-mutations.txt`, reproduced by `reproduce-mutations.sh`.

Raw CI job logs, as downloaded with `gh api repos/zeldadil/password-manager/actions/jobs/<id>/logs` (not committed):

- job 163240339288 (green): sha256 `ae81d806c49041eac40929880aa6ff7f26dc3ac5f9c6a4aa9a5bb633dedb45fc`
- job 163240469394 (red): sha256 `750493a034b4010e6846003e162bf78ed9fff45bdd7b5423e663b59ba549108f`

`ci-excerpts.sh` rebuilds the two excerpts from those logs. The synthetic per-run secrets that Playwright prints in an
assertion message are redacted in every file here. They exist only in the ephemeral E2E database, which is deleted
at the end of the run.

## Not covered here

- WebKit cannot launch on the QA host (missing system libraries). It is verified in CI only.
- The standalone `/generator` screen has no path into the form: "Fill form" is disabled there by design (FE-003f),
  and no link leads from it to `/resources/new`. The spec asserts this, so a change there shows up.

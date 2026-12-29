# Evidence — t_d31b31ee (argon2-browser pinned + permanent Argon2id conformance check)

Files in this directory are raw outputs of commands actually run by `backend` on 2026-12-29.

| File | Command | Result |
|---|---|---|
| `playwright-chromium-firefox.local.txt` | `pnpm exec playwright test tests/e2e/argon2id-conformance.spec.ts --project=chromium --project=firefox` | 18 passed |
| `vitest-argon2id-conformance.local.txt` | `cd packages/crypto && npx vitest run tests/argon2id-conformance.test.ts --reporter=verbose` | 17 passed |

## WebKit

Not runnable on the agent host: Playwright's WebKit build needs system libraries (libgtk-4, gstreamer, …)
that require root to install — the same limitation recorded on `t_b37ce45a`. WebKit runs in the GitHub
Actions `e2e` job (`playwright install --with-deps chromium firefox webkit`). The CI run on the PR is
the WebKit evidence; its run URL is recorded on the Kanban card `t_d31b31ee`.

## Mutation check (the check can go red)

Done locally, then reverted (not committed): the first byte of the frozen SEC-001 `ascii` tag in
`packages/crypto/tests/vectors/argon2id-vectors.ts` was changed from `98` to `99`. Result in Chromium:
both `SEC-001 KDF_PARAMS vector "ascii"` tests (lib and bundled builds) failed with
`Expected: "99cd0faa…"  Received: "98cd0faa…"`. With the file restored, all tests pass.

## Other checks run locally

- `packages/crypto`: `vitest run` → 70 passed (3 files); `tsc --noEmit` clean.
- `apps/services/api` (imports `KDF_PARAMS`): `tsc --noEmit` clean; `pnpm test` → 617 passed (27 files).
- `node scripts/qa/scan-test-data.mjs` → 14 findings, the same 14 as on `master` before this change
  (known false positives, none in the new files).

## Round 2 — QA D1 (packages/crypto tests not run in CI)

QA round 1 (`QA-VERDICT: fail`, attachment 217) found that `packages/crypto/package.json` had no
`test:unit` script, so the root `pnpm test:unit` (`pnpm -r run test:unit`) skipped every
`packages/crypto` test in CI, including the 17 conformance unit tests (pin guard, no-retype guard,
re-derivation of the frozen vectors with the server binding).

Fix: `"test:unit": "vitest run"` added to `packages/crypto/package.json`; ADR-009 §2.4 now names the
`unit` CI job (a required status check on `master`) as the place where the unit half runs.

| File | Command | Result |
|---|---|---|
| `crypto-test-unit.round2.local.txt` | `pnpm --filter @password-manager/crypto run test:unit` | 70 passed (3 files) |

The CI `unit` job log of the PR (run URL on the Kanban card) is the proof that CI now runs these tests.

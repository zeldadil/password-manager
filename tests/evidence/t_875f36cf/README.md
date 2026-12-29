# Evidence — t_875f36cf (DEP-2): react-router ReDoS advisory, v6 → v7 migration

Branch `frontend/t_875f36cf-react-router-v7`, built on top of
`backend/t_aa91ee35-cross-spawn-7.1.2` (DEP-1, commit `c10dd26`) as instructed by architect,
so the PR clears both halves of the `dependency-audit` gate.

## Criterion 1: a 6.x fix, or migrate to v7

- **No fix exists on 6.x.** `npm view react-router-dom dist-tags` shows `version-6: 6.30.6`
  (the version already installed), and the advisory's vulnerable range is
  `>=6.0.0 <7.18.3` (GHSA-x8j4-g9rr-8j87). So every 6.x release is affected.
- **Migrated to `react-router@^7.18.8`** (latest `version-7` tag, above the fixed 7.18.3),
  following the official v6 → v7 upgrade guide:
  - `react-router-dom` is replaced by `react-router` in `apps/web/package.json` and in the
    root `package.json` (the root devDependency serves `tests/integration/web`).
  - Every `from 'react-router-dom'` import is now `from 'react-router'` (28 files).
  - `App.tsx` takes `RouterProvider` from `react-router/dom` (the guide's "DOM-specific
    imports" step).
  - Future flags: the only v7 future-flag warning the v6 suite emitted was
    `v7_startTransition` (17 occurrences in the baseline runs). The app has no splat route
    with relative links (`v7_relativeSplatPath`), and no fetchers, actions, forms or SSR. So
    no other flag changes behaviour. **The route table (`routes.tsx`) is unchanged.**

## Criterion 2: audit clean, tests green, navigation covered

### Audit (`pnpm audit --prod`)

| | before | after |
|---|---|---|
| `audit-prod-*.txt` summary | 5 low, 8 moderate, **1 high** | 5 low, 5 moderate, **0 high** |
| react-router advisories | 4 (1 high, 3 moderate) | **0** (`grep -c react-router` = 0) |
| CI gate (`high+critical` from `--json`) | 1 | **0** |

The remaining prod findings are moderate/low `fast-uri`, `semver` and `fastify` advisories
under `apps/services/api`. They are below the gate's high threshold and out of scope.
The `pnpm audit` run that includes dev dependencies (`audit-all-*.txt`) is informational
only, since CI gates `--prod`: it goes from 32 high to 31 high, 7 critical unchanged, all of
them dev-only tooling.

### Test lanes (outputs in `before-*.txt` (v6, base branch) and `after-*.txt` (v7))

| lane | before (v6) | after (v7) |
|---|---|---|
| `pnpm lint` | pass | pass |
| `pnpm typecheck` | pass | pass |
| `pnpm test:unit`: web / api | 368 / 617 | 368 / 617 |
| `pnpm test:integration`: web / api / `tests/integration/web` | 43 / 617 / 18 | 43 / 617 / 18 |
| `apps/web pnpm test:a11y` | 21 | 21 |
| `pnpm build` | pass | pass (bundle carries react-router 7.18.8) |
| `pnpm test:e2e` | — | chromium ✓, firefox ✓, **webkit ✗ on this host** (see below) |

`stability-runs.txt` holds 10 consecutive `apps/web test:unit` runs at 368/368, plus
3 consecutive runs of each web integration lane.

**e2e / webkit:** WebKit cannot launch on the agent host. The host lacks system libraries
(`libgtk-4.so.1` and others; the full message is in `after-e2e.txt`). This is an environment
limit, not a regression: CI installs them with `playwright install --with-deps`. The e2e
spec (`tests/e2e/smoke.spec.ts`) is a browser-matrix smoke test that never loads the app.

### Navigation coverage: the existing tests that cover the routes, all green

- login → `/vault`: `LoginPage.test.tsx`, `tests/integration/web/auth-flow.integration.test.tsx`
- unlock → `/vault`: `UnlockPage.test.tsx`
- vault: `VaultPage.test.tsx`, `App.integration.test.tsx`
- guard redirects (fail-closed `/`, `*`, nested unknown paths, history replace): `routes.guards.test.tsx`, `routes.test.tsx`
- every route in the a11y sweep: `a11y/routes.a11y.test.tsx`

### Real-browser behaviour check: v6 vs v7 builds are identical

`route-probe.cjs` (an ad-hoc probe, not a CI test) serves the production build with
`vite preview` and loads 11 paths in Chromium and Firefox. For each one it records the final
pathname, the `<h1>`, `document.title`, `history.length` and any router errors.
`route-probe-before-v6.txt` (base branch build, react-router-dom 6.30.6) and
`route-probe-after-v7.txt` (this branch) are **byte-identical** (`diff` is empty). All 22
probes report 0 router errors, and `/`, `/does-not-exist` and `/vault/nope` still resolve to
`/login`.

## Changes needed beyond the import swap (and why)

1. **`apps/web/vitest*.config.ts` gains `resolve.conditions: ['module', 'browser', 'development|production']`**
   (Vite's client conditions, the ones the production build uses). Without it, vitest
   resolves `react-router` to its CJS build and `react-router/dom` to its ESM build. That
   gives two router contexts, and `App.test.tsx` failed with
   *"useNavigate() may be used only in the context of a <Router>"*. Two alternatives were
   tried and failed: `server.deps.inline` and `ssr.resolve.(external)conditions`.
   `deps.optimizer.web` also worked, but it is a heavier mechanism.
2. **Two test assertions now wait for the redirect render** (`LoginPage.test.tsx`,
   `UnlockPage.test.tsx`): `getByRole('heading', {name: 'Vault'})` →
   `await findByRole(...)`. v7 always wraps router state updates in `React.startTransition`
   (the former `v7_startTransition` flag), so the `/vault` render can commit one tick after
   the fetch resolves. Without the change, these tests failed intermittently (2 failures in
   5 runs). With it, 10 runs out of 10 pass. The app's behaviour is unchanged; only the test
   no longer assumes a synchronous commit.

## Pre-existing, unrelated

`node scripts/qa/scan-test-data.mjs` reports 13 findings both on the base branch and on this
branch. The findings are identical and none is in a file this PR touches. They are the known
ccTLD false positives described in Piège n°7 of `CLAUDE.md`, plus api/crypto fixtures.

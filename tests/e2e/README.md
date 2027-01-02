# E2E — Playwright Cross-Browser Matrix (QA-001c)

This directory is the E2E root for the Secure Password Manager. QA-001c configures the
Playwright browser matrix and the Playwright MCP server; QA-002 adds the real
E2E-WEB-\* / E2E-EXT-\* / E2E-CROSS-\* flows on top of this scaffold.

## Browser matrix

Defined in `playwright.config.ts` (repo root):

| Project      | Engine  | Device profile      | Status |
|--------------|---------|---------------------|--------|
| `chromium`   | Chromium| Desktop Chrome      | active |
| `firefox`    | Firefox | Desktop Firefox     | active |
| `webkit`     | WebKit  | Desktop Safari      | active |
| `firefox-extension` | Firefox (MV3 extension) | Desktop Firefox + packaged extension | stub — activates when `apps/browser-firefox/dist` exists (BR-*) |

## Specs

| Spec | Purpose |
|------|---------|
| `smoke.spec.ts` | each engine launches and renders a DOM (QA-001c) |
| `argon2id-conformance.spec.ts` | permanent Argon2id conformance check of the pinned `argon2-browser` (ADR-009, `t_d31b31ee`): RFC 9106 §5.3 vector + SEC-001 vectors frozen from the server binding, both library builds, byte-for-byte. Correctness only, no timing. Parameters come from `packages/crypto/src/kdf-params.ts`, vectors from `packages/crypto/tests/vectors/argon2id-vectors.ts` (re-proved against the server binding by `packages/crypto/tests/argon2id-conformance.test.ts`). |
| `web/*.spec.ts` | Web UI critical paths against the real stack (API + production build), projects `web-chromium` / `web-firefox` / `web-webkit` (QA-002a, `t_6adb0178`). See [web/README.md](web/README.md). |

## Run

```bash
# Install browsers once (CI uses the same command with sudo-capable --with-deps):
pnpm test:e2e:install          # = playwright install --with-deps chromium firefox webkit

# Run the full matrix:
pnpm test:e2e                  # = playwright test

# Run a single project:
pnpm exec playwright test --project=firefox

# Open the last HTML report:
pnpm test:e2e:report
```

## CI

The `e2e` job (`.github/workflows/ci.yml`) installs the three browser binaries
(`playwright install --with-deps chromium firefox webkit`, cached under
`~/.cache/ms-playwright`) and then runs `pnpm test:e2e`. Playwright's `webServer`
starts the API and the production build of `apps/web` for the `web-*` projects
(see [web/README.md](web/README.md)). On failure, Playwright's
trace/screenshot/video are retained under `test-results/` and the HTML report under
`playwright-report/`; the job uploads both with `if: always()`.

After the run, the step **E2E per-engine verdict** gives each engine its own verdict
(next section) and fails the job when an engine did not really pass.

**Time budget (`t_cc151ab5`).** In CI the whole Playwright run is capped by
`globalTimeout` (25 min, `playwright.config.ts`; green runs take 12–19 min). A stuck
run ends there: Playwright reports the stuck test only as "did not run" (no error, no
trace), so `tests/e2e/support/stuck-test-reporter.ts` names it (job log, `::error`
annotation, job summary and `test-results/stuck-tests.json`). The HTML/JSON report
is still written and the job fails and uploads it. `ci.yml` backs this with step caps
(browser install 5 min, E2E tests 27 min) and a job cap of 35 min; the measured
durations behind each value are in `tests/evidence/t_cc151ab5/`. Let a stuck run hit
these caps rather than cancelling it by hand: a cancelled job uploads nothing.

## Cross-browser matrix — one verdict per engine (QA-002c, `t_c3b98d8e`)

The critical paths run on the three engines as distinct Playwright projects:
`chromium` / `firefox` / `webkit` (engine-level specs) and `web-chromium` /
`web-firefox` / `web-webkit` (web flows). `playwright test` exits 0 as long as no test
is *unexpected*. On its own it does not tell "WebKit passed" apart from "WebKit did not
run" or "WebKit skipped half the suite". `scripts/qa/e2e-engine-matrix.mjs` reads
`test-results/report.json` and gives each of the 6 projects its own `PASS`/`FAIL`:

| Rule | Fails the engine when |
|---|---|
| `M1_PROJECT_MISSING` | the project has no test in the report (engine not run, filtered out, dropped from the config) |
| `M2_TEST_SET_DIVERGES` | a test runs on some engines of a family and not on the others (per-engine `testIgnore`/`grep`) |
| `M3_UNEXPECTED` | a test failed unexpectedly or is `flaky` |
| `M4_ENGINE_SKIP` | a test is skipped on this engine but runs on the others, with no `engine-limitation` annotation |
| `M5_SKIP_UNTRACKED` | a test is skipped on every engine where it exists with no card id (`t_xxxxxxxx`) in its title or skip/fixme annotation (an engine where the test is absent is named by `M1`/`M2` only) |
| `M6_ENGINE_NOT_EXERCISED` | every test of the project was skipped |
| `M7_EXPECTED_FAIL_DIVERGES` | a `test.fail()` holds on this engine only, with no `engine-limitation` annotation |

A skipped engine is never counted as a pass. In CI the verdicts show up in three
places: a per-engine table in the job summary (the run page linked from the PR
checks), one `::notice`/`::error` annotation per engine on the PR, and
`test-results/engine-matrix.json` inside the uploaded `playwright-report` artifact.
The checker is self-tested before the E2E run (`scripts/qa/e2e-engine-matrix.selftest.mjs`,
synthetic reports: each rule fires on the right engine only, compliant controls pass).

```bash
pnpm test:e2e                                       # full matrix → test-results/report.json
node scripts/qa/e2e-engine-matrix.mjs               # per-engine verdict, exit 1 if an engine FAILs
node scripts/qa/e2e-engine-matrix.selftest.mjs      # non-vacuity proof of the checker
# A partial local run must name the projects it ran, otherwise the others are M1:
node scripts/qa/e2e-engine-matrix.mjs --projects web-chromium,web-firefox
```

### Declaring an engine difference (no silent `test.skip`)

A behaviour that differs between engines is either fixed or written down. To skip or
pin a test on one engine only, the test must carry an `engine-limitation` annotation
whose description gives the reason, and the difference goes in the register below:

```ts
test('…', async ({ browserName }, testInfo) => {
  if (browserName === 'webkit') {
    testInfo.annotations.push({ type: 'engine-limitation', description: 'why — and the card that tracks it' });
  }
  test.skip(browserName === 'webkit', 'see engine-limitation');
  // …
});
```

The checker lists every annotated limitation in the job summary. A per-engine skip or
`test.fail()` without one fails that engine (`M4` / `M7`).

### Engine-difference register

Measured on GitHub Actions run `52765172658` (workflow `ci.yml`, job `e2e`,
master `a749184`, Playwright 1.63.0, `ubuntu-latest`): 10 engine-level tests and
33 web tests per engine. Every test has the **same status on the three engines**: no
per-engine skip, no per-engine `test.fail()`. The only per-engine items are (since
`t_2914ae3d`, D5 is one annotated per-engine skip, Chromium-only by tooling):

| # | Difference | Engines | Status | Handling |
|---|---|---|---|---|
| D1 | Under the SEC-001 CSP as written, the Argon2id WASM module is blocked on every engine, but **WebKit raises no `securitypolicyviolation` event** (console line only). Chromium and Firefox report `script-src:wasm-eval`. | WebKit | known engine limitation (not fixable in the app) | `security-csp.spec.ts` waits for a violation **or** a CSP console line, so a regression of the served policy is caught at the same assertion on all three engines. Its `test.fail()` pin (`t_c1c9b52e`) was removed by `t_8e08359a`: the served policy carries `'wasm-unsafe-eval'`. The refusal is still produced on purpose, as a fault injector, by `argon2-unavailable.spec.ts`. It records the per-engine observation (`observed` annotation, copied to the job summary). Consequence for the product: CSP violation reporting would not see this refusal from Safari users. That is an input for the policy decision on `t_c1c9b52e`, not a test gap. |
| D2 | WebKit **cannot launch on the team's local host** (missing system libraries such as `libgstapp-1.0`, `libmanette-0.2`, `libenchant-2`, `libsecret-1`; `playwright install-deps` needs root, finding #387 of spike `t_b37ce45a`, re-checked on 2026-12-30). | WebKit (local only) | host limitation, not an engine difference | CI (`ubuntu-latest`, `--with-deps`) installs them and runs WebKit for real. The CI verdict is the reference for WebKit. Locally the launch **fails** (`M3`), it is never skipped, so a local run cannot pass WebKit by accident. |
| D3 | **WebKit desktop is not Safari on iOS** (no mobile viewport, touch, iOS WebKit build, memory limits, autofill or keychain). | — | **not verified**: residual risk | The Argon2id conformance and every web flow pass on WebKit desktop in CI. That does not cover iOS. The human card `t_144763e4` (physical device) was **archived without being run** on 2026-12-29 because no device was available, so mobile Safari conformance is **not verified**. The residual risk is carried on `t_bf583105` (release). If a device becomes available, the card is recreated. |
| D4 | The Firefox MV3 extension project is still a stub (`firefox-extension`, commented out in `playwright.config.ts`). | Firefox | not yet built | Activated by the BR-* cards once `apps/browser-firefox/dist` exists. It is not one of the 6 required projects until then. |
| D5 | **Heap snapshots are Chromium-only**: `web/import-memory.spec.ts` (`t_2914ae3d`, ADR-014 §5.4) reads the renderer heap through CDP `HeapProfiler`, which Firefox and WebKit do not expose to Playwright. | Firefox, WebKit | tooling limitation, not an app difference | The 3 tests are skipped on web-firefox / web-webkit with an `engine-limitation` annotation. The fix they pin (the CSV parser copies every field, `detachString`) is plain JS, identical on every engine; its value equality is unit-tested (`browserCsv.test.ts`). Whether SpiderMonkey / JavaScriptCore would have kept the file text through a substring is **not measured**. |

## Playwright MCP server

`.mcp.json` (repo root) registers three Playwright MCP servers — one per engine — so an
MCP-capable agent (QA exploratory sessions, dogfooding, Cursor/Claude Code/VS Code) can
drive any of the three browsers against a running build:

```jsonc
{
  "mcpServers": {
    "playwright-chromium": { "command": "npx", "args": ["-y", "@playwright/mcp@0.0.81", "--headless", "--browser", "chromium"] },
    "playwright-firefox":  { "command": "npx", "args": ["-y", "@playwright/mcp@0.0.81", "--headless", "--browser", "firefox"] },
    "playwright-webkit":   { "command": "npx", "args": ["-y", "@playwright/mcp@0.0.81", "--headless", "--browser", "webkit"] }
  }
}
```

Notes:

- `@playwright/mcp` drives one engine per server process; three entries cover the full
  matrix. For interactive local debugging drop `--headless`.
- The MCP server is pinned to a specific version (`@0.0.81`) per the version-pinning rule
  (TEST_STRATEGY.md §4); bump it deliberately alongside `@playwright/test`.
- The MCP server is for agent-driven interaction; the scripted suite above
  (`@playwright/test`) is the CI-gated path. Both install the same browser binaries.

## Conventions (from TEST_STRATEGY.md)

- **Flake policy (§10):** `retries: 0` — a flaky test is a P1 defect, never silently retried.
- **Artifacts (§9, §11):** `test-results/` + `playwright-report/` are git-ignored and
  uploaded by QA-001g (retention 14 days, release candidates 90 days).
- **Synthetic data (AR-4, §7):** E2E users are created through the real registration API
  on a fresh per-run database; no real secrets/domains/PII anywhere under `tests/`.
- **Environments (§3.4):** production-mode built bundle (not the dev server) so CSP and
  headers are exercised realistically. `E2E_BASE_URL` overrides the target.

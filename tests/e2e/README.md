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

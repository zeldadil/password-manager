# Evidence — t_8e08359a (SEC-001 web CSP served by `vite preview`)

All runs on the team's local host, 2026-12-30, branch `frontend/t_8e08359a-web-csp-preview`.
WebKit cannot launch on this host (tests/e2e/README.md, D2); CI is the reference for WebKit.

| File | What it shows |
|---|---|
| `unit-csp-green.txt` | `apps/web/csp.test.ts`, 7/7 pass: exact SEC-001 policy, `'wasm-unsafe-eval'` present, no `'unsafe-eval'` / `'unsafe-inline'` / `*`, enforcing header, `preview.headers` = the constant, dev server sends no CSP (config + real HTTP response) |
| `unit-negative-no-preview.txt` | negative control: `preview.headers` commented out → "vite preview sends the shared policy constant" fails |
| `unit-negative-csp-on-dev.txt` | negative control: `server.headers: webCspHeaders` added → both dev-server tests fail |
| `csp-3engines.txt` | `security-csp.spec.ts` on web-chromium + web-firefox + web-webkit: 10 pass (Chromium, Firefox); the 5 WebKit failures are the browser launch failure (missing host libraries, D2), not assertions |
| `negative-control-no-header.txt` | E2E negative control: `preview.headers` commented out → tests 1, 2, 4 and 5 red on Chromium and Firefox; positive control (3) stays green |
| `web-full.txt` | whole web suite (Chromium + Firefox) with the policy served, BEFORE the XSS control fix: 72 pass, 2 skipped (pre-existing), 2 fail = `security-xss` positive control, whose injected `onerror`/`onload` handlers are now blocked by the served CSP |
| `xss.txt` | `security-xss.spec.ts` after the fix (the control's document is served without the CSP): 6/6 pass |
| `final-csp-xss-argon2.txt` | final run on the restored config: `security-csp`, `security-xss`, `argon2-unavailable`, Chromium + Firefox, 24/24 pass |
| `web-unit-summary.txt` | `apps/web` `pnpm test`: 56 files, 777 tests pass |

## After merging master (QA-002d `a11y-axe` / `visual` specs, t_0c22d797)

| File | What it shows |
|---|---|
| `post-merge-a11y-visual-csp.txt` | `a11y-axe` + `visual` + `security-csp` under the served policy, Chromium + Firefox: 16 pass; 6 `a11y-axe` failures, all from the spec's own contrast **mutation** self-check ("did not fail color-contrast"). It injected an inline `<style>`, which `style-src 'self'` now blocks; the real axe assertions passed |
| `post-merge-a11y-fixed.txt` | after `support/axe.ts` applies that mutation via a constructed stylesheet (`adoptedStyleSheets`, CSSOM): `a11y-axe` 8/8 |
| `web-full-post-merge.txt` | whole web suite, Chromium + Firefox, merged branch: 86 passed, 2 skipped, 0 failed (the 2 `✘` lines are the expected-fail `test.fail()` pin of `t_e74cfcda`, counted as passed) |

#!/usr/bin/env bash
# E2E security specs on master (chromium + firefox; webkit cannot launch on this host).
set -u
cd "$(dirname "$0")/repo"
export E2E_API_PORT=3391 E2E_CLOCK_PORT=3392 E2E_WEB_PORT=4391
pnpm exec playwright test \
  tests/e2e/web/security-xss.spec.ts tests/e2e/web/security-tamper.spec.ts \
  tests/e2e/web/security-csp.spec.ts tests/e2e/web/session-expiry.spec.ts \
  tests/e2e/web/rate-limit.spec.ts \
  --project=web-chromium --project=web-firefox --reporter=line > ../out/11-e2e-security.txt 2>&1
echo "11-e2e-security exit=$?" >> ../out/00-summary.txt

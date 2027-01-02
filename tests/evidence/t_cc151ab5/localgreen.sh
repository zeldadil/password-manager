#!/bin/bash
# Control: a normal green run prints no stuck-test block and writes no stuck-tests.json.
cd "$(dirname "$0")/repo"
export CI=1 E2E_API_PORT=3391 E2E_CLOCK_PORT=3392 E2E_WEB_PORT=4391
pnpm exec playwright test --project=chromium tests/e2e/smoke.spec.ts > ../local-green.txt 2>&1
echo "exit=$?" | tee -a ../local-green.txt
grep -c "Run ended" ../local-green.txt
ls test-results/stuck-tests.json 2>&1 | tee -a ../local-green.txt
tail -6 ../local-green.txt

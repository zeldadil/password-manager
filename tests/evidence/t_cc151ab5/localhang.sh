#!/bin/bash
# Local hang probe: real config (CI=1), global timeout overridden to 150 s on the CLI
# (the 25 min CI value is exercised by the CI negative control).
cd "$(dirname "$0")/repo"
export CI=1 E2E_API_PORT=3391 E2E_CLOCK_PORT=3392 E2E_WEB_PORT=4391
rm -rf playwright-report test-results
start=$(date +%s)
pnpm exec playwright test --project=chromium tests/e2e/qa-hang.probe.spec.ts --global-timeout=150000 > ../local-hang.txt 2>&1
rc=$?
end=$(date +%s)
echo "exit=$rc elapsed=$((end-start))s" | tee -a ../local-hang.txt
ls -la playwright-report/index.html test-results/report.json 2>&1 | tee -a ../local-hang.txt
find test-results -name 'trace.zip' | tee -a ../local-hang.txt
rm -rf ../local-hang-out && mkdir -p ../local-hang-out && cp -r playwright-report test-results ../local-hang-out/

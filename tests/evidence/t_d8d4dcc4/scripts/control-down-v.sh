#!/bin/bash
# Non-vacuity control for AC2: with `down -v` (data volume deleted) the verify phase MUST fail.
# Project pm-qa only. Ends with the QA stack removed (containers, network, volumes).
set -uo pipefail
cd "$(dirname "$0")"
ALLOW_V=1 bash qc.sh down -v
echo "down -v exit=$?; pm-qa volumes left: $(docker volume ls -q --filter label=com.docker.compose.project=pm-qa | wc -l)"
bash qc.sh up -d
echo "up exit=$?"
cd ../repo
PM_QA_PHASE=verify PM_QA_STATE=../ev/lan-state.json PM_QA_REPORT=../ev/report-control.json timeout 300 pnpm exec playwright test -c qa-lan/playwright.lan.config.ts --project chromium
echo "verify-after-down-v exit=$? (expected non-zero)"
cd ../ev
ALLOW_V=1 bash qc.sh down -v
echo "final teardown exit=$?"
docker image rm password-manager-api:qa-t_d8d4dcc4 password-manager-web:qa-t_d8d4dcc4 >/dev/null 2>&1 && echo "qa images removed" || echo "NOTE qa images left"
docker ps -a --filter label=com.docker.compose.project=pm-qa --format '{{.Names}}' | wc -l
docker ps --filter label=com.docker.compose.project=password-manager --format 'live stack untouched: {{.Names}} {{.Status}}'

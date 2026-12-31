#!/bin/bash
# AC2 persistence: down (WITHOUT -v) then up on project pm-qa only, then re-run the UI check.
set -uo pipefail
cd "$(dirname "$0")"
vol() { docker volume inspect pm-qa_pm_data --format '{{.Name}} created={{.CreatedAt}}' 2>&1; }
echo "== before: $(vol)"
docker ps -a --filter label=com.docker.compose.project=pm-qa --format '{{.Names}} {{.ID}} {{.Status}}'
bash qc.sh down
echo "down exit=$?"
echo "== after down: containers=$(docker ps -a -q --filter label=com.docker.compose.project=pm-qa | wc -l) volume: $(vol)"
docker ps --filter label=com.docker.compose.project=password-manager --format 'live stack untouched: {{.Names}} {{.Status}}'
bash qc.sh up -d
echo "up exit=$?"
echo "== after up: $(vol)"
docker ps -a --filter label=com.docker.compose.project=pm-qa --format '{{.Names}} {{.ID}} {{.Status}}'
cd ../repo
PM_QA_PHASE=verify PM_QA_STATE=../ev/lan-state.json PM_QA_REPORT=../ev/report-verify.json timeout 500 pnpm exec playwright test -c qa-lan/playwright.lan.config.ts
echo "verify exit=$?"

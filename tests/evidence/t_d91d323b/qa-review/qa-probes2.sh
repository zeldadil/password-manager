#!/usr/bin/env bash
# Rebuild clean images, run the PR's web-tls-modes.sh, and probe proxy path matching. t_d91d323b QA.
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/r249a
cd "$R/clean"
LAN=$(ip -4 route get 1.1.1.1 | awk '{print $7}')
BASE="https://${LAN}:28443"
docker compose build > "$R/rebuild.txt" 2>&1 && echo "clean rebuild ok (HEAD $(git rev-parse --short HEAD), status '$(git status --porcelain | grep -v '^?? .env$')')"
echo "== web-tls-modes.sh (PR script, port 18444)"
bash deploy/smoke/web-tls-modes.sh password-manager-web:local 2>&1 | grep -E '^(PASS|FAIL|==)'
echo "== proxy path-matching probes"
docker compose up -d --wait --wait-timeout 180 >/dev/null 2>&1 && echo "stack up"
for p in '/api/v1/../openapi.json' '/api/v1/%2e%2e/openapi.json' '/auth/..%2fopenapi.json' '/health/../openapi.json' '//openapi.json' '/OPENAPI.JSON' '/health?x=1' '/healthz' '/auth' '/api/v1'; do
  r=$(curl -sk --path-as-is -o "$R/b.txt" -w '%{http_code} %{content_type}' "${BASE}${p}")
  h=$(head -c 60 "$R/b.txt" | tr -d '\n')
  echo "$p → $r | ${h}"
done
echo "== API direct from host on the compose network address (container IP, not LAN)"
curl -s -m 3 -o /dev/null -w 'http://172.31.250.3:3000/health from host → %{http_code}\n' http://172.31.250.3:3000/health || echo "unreachable"
docker compose down -v >/dev/null 2>&1; echo "torn down"

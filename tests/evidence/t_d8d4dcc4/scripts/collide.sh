#!/bin/bash
# Shows that the UNMODIFIED compose.yaml cannot start a second project beside the
# live one (fixed subnet). No build (so the shared :local tags are not rebuilt).
cd "$(dirname "$0")/../repo"
docker compose -p pm-qa-collide create --no-build 2>&1 | tail -3
echo "exit=$?"
docker compose -p pm-qa-collide rm -f 2>&1 | tail -1
docker network rm pm-qa-collide_pm 2>/dev/null || true
docker ps -a --filter label=com.docker.compose.project=pm-qa-collide --format '{{.Names}}'

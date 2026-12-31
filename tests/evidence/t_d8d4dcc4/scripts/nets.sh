#!/bin/bash
cd "$(dirname "$0")"
docker network ls -q | while read -r n; do docker network inspect "$n" --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'; done
docker compose -p pm-qa -f ../repo/compose.yaml -f compose.qa.yaml config --format json | python3 -m json.tool | grep -A8 '"networks": {' | tail -12

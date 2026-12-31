#!/usr/bin/env bash
# Supplementary QA probes t_d91d323b: persistence marker, layer-scan non-vacuity, migration failure.
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/r249a
cd "$R/clean"
LAN=$(ip -4 route get 1.1.1.1 | awk '{print $7}')
BASE="https://${LAN}:28443"
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; }

echo "== P1 persistence with a marker row"
api=$(docker compose ps -q api)
docker exec "$api" node -e "const D=require('better-sqlite3');const d=new D('/data/pm.db');d.exec('create table if not exists qa_marker(v text)');d.prepare('insert into qa_marker values (?)').run('qa-t_d91d323b');console.log('inserted')"
docker compose down >/dev/null 2>&1
docker compose up -d --wait --wait-timeout 180 >/dev/null 2>&1 || fail "up after down"
api=$(docker compose ps -q api)
v=$(docker exec "$api" node -e "const D=require('better-sqlite3');const d=new D('/data/pm.db',{readonly:true});console.log(d.prepare('select v from qa_marker').get().v)" 2>&1)
[ "$v" = "qa-t_d91d323b" ] && pass "marker row survives down/up ($v)" || fail "marker lost: $v"
docker compose logs --no-color api | grep -c 'All migrations applied' | sed 's/^/migrate runs logged (container lifetime): /'

echo "== P2 layer scan non-vacuity (positive control image with a planted needle and a .env)"
W=$(mktemp -d)
printf 'PLANTED=%s\n' "$(sed -n 1p "$R/needles.txt")" > "$W/.env"
printf 'FROM password-manager-api:local\nCOPY .env /tmp/.env\n' > "$W/Dockerfile"
docker build -q -t qa-needle:tmp "$W" >/dev/null
docker save qa-needle:tmp -o "$R/n.tar"; mkdir -p "$R/nx"; tar -xf "$R/n.tar" -C "$R/nx"
nl=0; hits=0
while IFS= read -r layer; do
  nl=$((nl+1))
  tar -tf "$layer" 2>/dev/null | grep -qE '(^|/)\.env$' && hits=$((hits+1))
  tar -xOf "$layer" 2>/dev/null | grep -a -F -f "$R/needles.txt" -q && hits=$((hits+1))
done < <(find "$R/nx" -type f \( -name 'layer.tar' -o -path '*/blobs/sha256/*' \) -size +0)
echo "files scanned: $nl, hits: $hits"
[ $hits -ge 2 ] && pass "scanner detects planted .env + needle (non-vacuous)" || fail "scanner blind"
docker rmi -f qa-needle:tmp >/dev/null; rm -rf "$R/nx" "$R/n.tar" "$W"
# count of layers in real images
for img in password-manager-api:local password-manager-web:local; do
  echo "$img layers: $(docker image inspect "$img" --format '{{len .RootFS.Layers}}') size: $(docker image inspect "$img" --format '{{.Size}}')"
done

echo "== P3 migration failure: corrupt DB on a fresh volume → api never serves, bounded restarts, web never healthy"
docker compose down >/dev/null 2>&1
docker volume create qa249-bad >/dev/null
docker run --rm -v qa249-bad:/data alpine sh -c 'printf "this is not sqlite" > /data/pm.db; chown -R 10001:10001 /data'
cat > "$R/clean/compose.qa-bad.yaml" <<'EOF'
services:
  api:
    volumes: !override
      - qa249-bad:/data
volumes:
  qa249-bad:
    external: true
EOF
docker compose -f compose.yaml -f compose.qa-bad.yaml up -d --wait --wait-timeout 90 > "$R/bad-up.txt" 2>&1 && fail "stack healthy on a corrupt DB" || pass "compose up fails on corrupt DB: $(tail -1 "$R/bad-up.txt")"
sleep 45
api=$(docker compose ps -a -q api); web=$(docker compose ps -a -q web)
echo "api: $(docker inspect "$api" --format 'status={{.State.Status}} exit={{.State.ExitCode}} restarts={{.RestartCount}}')"
echo "web: $(docker inspect "$web" --format 'status={{.State.Status}}')"
docker compose logs --no-color api | grep -v '^\s*$' | sort | uniq -c | sort -rn | head -5
c=$(curl -sk -m 3 -o /dev/null -w '%{http_code}' "${BASE}/health" || true); echo "/health via proxy: $c"
docker compose -f compose.yaml -f compose.qa-bad.yaml down >/dev/null 2>&1
docker volume rm qa249-bad >/dev/null
rm -f "$R/clean/compose.qa-bad.yaml"
echo "== teardown of the QA stack (own volumes)"
docker compose down -v >/dev/null 2>&1
docker volume ls --format '{{.Name}}' | grep -c '^password-manager_' | sed 's/^/remaining password-manager volumes: /'

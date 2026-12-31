#!/usr/bin/env bash
# QA independent AC2/AC3 run for t_d91d323b (PR #249 merged onto origin/master).
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/r249a
SRC=$R/repo
CL=$R/clean
LAN=$(ip -4 route get 1.1.1.1 | awk '{print $7}')
PORT=28443
BASE="https://${LAN}:${PORT}"
FAILS=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILS=$((FAILS + 1)); }

echo "== clean clone of qa-merge ($(git -C "$SRC" rev-parse --short qa-merge)) = master $(git -C "$SRC" rev-parse --short origin/master) + PR head $(git -C "$SRC" rev-parse --short pr249)"
git clone -q --no-hardlinks -b qa-merge "$SRC" "$CL"
cd "$CL"
echo "untracked/ignored before: $(git status --porcelain --ignored | wc -l)"
git check-ignore -q .env && pass ".env is git-ignored" || fail ".env is NOT git-ignored"

cp .env.example .env
umask 077
PK=$(openssl rand -base64 32)
JS=$(openssl rand -hex 32)
sed -i "s#^PM_SITE_ADDRESS=.*#PM_SITE_ADDRESS=${BASE}#; s#^PM_HTTPS_PORT=.*#PM_HTTPS_PORT=${PORT}#; s#^PRELOGIN_FAKE_KEY=.*#PRELOGIN_FAKE_KEY=${PK}#; s#^JWT_SECRET=.*#JWT_SECRET=${JS}#" .env
# fingerprints only (public repo)
echo "secret fingerprints: PK sha256=$(printf %s "$PK" | sha256sum | cut -c1-16) JS sha256=$(printf %s "$JS" | sha256sum | cut -c1-16)"
printf '%s\n%s\n' "$PK" "$JS" > "$R/needles.txt"

echo "== docker compose up -d --build"
start=$(date +%s)
if docker compose up -d --build --wait --wait-timeout 300 > "$R/up.txt" 2>&1; then pass "compose up --build --wait ($(( $(date +%s) - start ))s)"; else fail "compose up"; tail -30 "$R/up.txt"; docker compose logs --no-color | tail -40; fi
docker compose ps --format '{{.Service}} {{.State}} {{.Health}} {{.Ports}}'

hdr() { curl -sk -o /dev/null -D - "$1" | tr -d '\r'; }
EXP=$(node --experimental-strip-types --no-warnings deploy/smoke/print-csp.ts)
echo "expected CSP sha256 $(printf %s "$EXP" | sha256sum | cut -c1-16)"

b=$(curl -sk "${BASE}/health"); c=$(curl -sk -o /dev/null -w '%{http_code}' "${BASE}/health")
[ "$c" = 200 ] && pass "/health via proxy $c $b" || fail "/health $c $b"
for p in / /login /vault /vault/does/not/exist; do
  h=$(hdr "${BASE}${p}"); code=$(printf '%s\n' "$h" | awk 'NR==1{print $2}')
  csp=$(printf '%s\n' "$h" | sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p')
  n=$(printf '%s\n' "$h" | grep -ci '^content-security-policy:')
  [ "$code" = 200 ] && [ "$csp" = "$EXP" ] && [ "$n" = 1 ] && pass "$p 200, exactly one CSP header, exact" || fail "$p code=$code n=$n csp='$csp'"
done
# app actually served (index.html with module script)
curl -sk "${BASE}/vault" | grep -q '<script type="module"' && pass "/vault serves index.html (module script)" || fail "/vault body not the app"
js=$(curl -sk "${BASE}/" | grep -o 'src="/assets/[^"]*\.js"' | head -1 | cut -d'"' -f2)
[ -n "$js" ] && c=$(curl -sk -o /dev/null -w '%{http_code} %{content_type}' "${BASE}${js}") && echo "$c" | grep -q '^200 .*javascript' && pass "asset ${js} → $c" || fail "asset '$js' → $c"
# API routes reachable through proxy (prelogin, auth)
c=$(curl -sk -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{"identifier":"qa-probe@example.test"}' "${BASE}/auth/prelogin")
echo "POST /auth/prelogin → $c"; [ "$c" = 200 ] && pass "/auth/prelogin proxied 200" || fail "/auth/prelogin $c"
c=$(curl -sk -o /dev/null -w '%{http_code}' "${BASE}/api/v1/resources")
[ "$c" = 401 ] && pass "/api/v1/resources unauthenticated → 401 (proxied to API)" || fail "/api/v1/resources → $c"
ct=$(curl -sk -o /dev/null -w '%{content_type}' "${BASE}/openapi.json"); case "$ct" in text/html*) pass "/openapi.json not proxied ($ct)";; *) fail "/openapi.json $ct";; esac
# no SNI handshake on IP
s=$(echo | timeout 5 openssl s_client -noservername -connect "${LAN}:${PORT}" 2>/dev/null | openssl x509 -noout -issuer 2>/dev/null)
case "$s" in *Caddy*) pass "TLS without SNI OK ($s)";; *) fail "no-SNI handshake '$s'";; esac
plain=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://${LAN}:${PORT}/" || true); [ "$plain" != 200 ] && pass "plain HTTP not served ($plain)" || fail "plain http 200"
# API not on host/LAN
api=$(docker compose ps -q api); web=$(docker compose ps -q web)
[ "$(docker inspect "$api" --format '{{json .HostConfig.PortBindings}}')" = "{}" ] && pass "api no PortBindings" || fail "api bindings"
docker port "$api" | grep -q . && fail "api docker port: $(docker port "$api")" || pass "docker port api: none"
echo "web ports: $(docker port "$web" | tr '\n' ' ')"
# runtime hardening
for s in api web; do id=$(docker compose ps -q $s); echo "$s: user=$(docker inspect $id --format '{{.Config.User}}') ro=$(docker inspect $id --format '{{.HostConfig.ReadonlyRootfs}}') capdrop=$(docker inspect $id --format '{{.HostConfig.CapDrop}}') sec=$(docker inspect $id --format '{{.HostConfig.SecurityOpt}}') restart=$(docker inspect $id --format '{{.HostConfig.RestartPolicy.Name}}:{{.HostConfig.RestartPolicy.MaximumRetryCount}}')"; done
docker exec "$api" id; docker exec "$web" id
# toolchain / package manager absence in api image
docker run --rm --entrypoint sh password-manager-api:local -c 'for b in gcc g++ cc make python3 python npm npx corepack yarn pnpm apt-get; do if command -v $b >/dev/null 2>&1; then echo "present $b"; else echo "absent $b"; fi; done; node --version' > "$R/toolchain.txt"
cat "$R/toolchain.txt"
grep -E '^present (gcc|g\+\+|cc|make|python3|python|npm|npx|corepack|yarn|pnpm)$' "$R/toolchain.txt" && fail "toolchain/pm present in api image" || pass "no toolchain / package manager in api image"
grep -q '^v22\.' "$R/toolchain.txt" && pass "api image Node 22" || fail "api node version"
docker run --rm --entrypoint sh password-manager-web:local -c 'command -v node || echo no-node; ls /srv | head -5; caddy version' 
# migrations + data
docker exec "$api" node -e "const D=require('better-sqlite3');const d=new D('/data/pm.db',{readonly:true});console.log('tables',d.prepare(\"select count(*) c from sqlite_master where type='table'\").get().c);" 2>&1 || echo "(node -e better-sqlite3 not resolvable from cwd)"
docker compose logs --no-color api | grep -i -E 'migrat|listening|startup' | head -10
# persistence: register an account row via prelogin? use a marker in the DB is impossible (ro). Use volume file inode/size + created table count.
v1=$(docker run --rm -v password-manager_pm_data:/d alpine sh -c 'ls -l /d; sha256sum /d/pm.db | cut -c1-16')
echo "volume before down: $v1"
docker compose down > /dev/null 2>&1
docker volume ls --format '{{.Name}}' | grep -q '^password-manager_pm_data$' && pass "pm_data survives down" || fail "pm_data deleted by down"
docker compose up -d --wait --wait-timeout 180 > /dev/null 2>&1 && pass "up again after down" || fail "second up"
c=$(curl -sk -o /dev/null -w '%{http_code}' "${BASE}/health"); [ "$c" = 200 ] && pass "/health after down/up" || fail "/health after down/up $c"
# secrets in images / history / inspect
for img in password-manager-api:local password-manager-web:local; do
  docker history --no-trunc "$img" --format '{{.CreatedBy}}' > "$R/hist.txt"
  docker image inspect "$img" > "$R/insp.txt"
  if grep -F -f "$R/needles.txt" "$R/hist.txt" "$R/insp.txt" >/dev/null; then fail "$img: secret in history/inspect"; else pass "$img: no secret in history/inspect"; fi
  grep -E -i 'JWT_SECRET|PRELOGIN_FAKE_KEY' "$R/hist.txt" | grep -v '^#' | head -3
  docker save "$img" -o "$R/img.tar"
  mkdir -p "$R/imgx"; tar -xf "$R/img.tar" -C "$R/imgx"
  hits=0
  while IFS= read -r layer; do
    if tar -tf "$layer" 2>/dev/null | grep -E '(^|/)\.env$|(^|/)\.env\.(local|production)$|\.db$|(^|/)\.git/' ; then hits=$((hits+1)); fi
    if tar -xOf "$layer" 2>/dev/null | grep -a -F -f "$R/needles.txt" -q; then echo "SECRET bytes in $layer"; hits=$((hits+1)); fi
  done < <(find "$R/imgx" -type f \( -name 'layer.tar' -o -path '*/blobs/sha256/*' \) -size +0)
  [ $hits = 0 ] && pass "$img: no .env/.db/.git file and no secret bytes in any layer" || fail "$img: $hits layer hits"
  rm -rf "$R/imgx" "$R/img.tar"
done
# logs contain no secret
docker compose logs --no-color > "$R/logs.txt" 2>&1
grep -F -f "$R/needles.txt" -q "$R/logs.txt" && fail "secret in compose logs" || pass "no secret in compose logs ($(wc -l < "$R/logs.txt") lines)"
echo "== result: ${FAILS} failure(s)"

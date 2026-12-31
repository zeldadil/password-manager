#!/bin/bash
# AC2 secrets: no secret in image history/inspect/layers, nor in container logs.
# Secret values are read from the QA clone's .env and NEVER printed (only hit counts).
set -uo pipefail
cd "$(dirname "$0")"
EV="$PWD"
set -a; . ../repo/.env; set +a
pass=0; fail=0
ok() { echo "PASS $*"; pass=$((pass+1)); }
ko() { echo "FAIL $*"; fail=$((fail+1)); }
# needles: the two secrets, plus the synthetic master passwords of the E2E accounts
NEEDLES="$(mktemp)"; chmod 600 "$NEEDLES"
printf '%s\n%s\n' "$PRELOGIN_FAKE_KEY" "$JWT_SECRET" > "$NEEDLES"
python3 - "$EV/lan-state.json" >> "$NEEDLES" <<'PY'
import json,sys
for a in json.load(open(sys.argv[1])).values(): print(a["mp"])
PY
echo "needles: $(wc -l < "$NEEDLES") (2 secrets + E2E master passwords), values not printed"
count() { grep -a -F -c -f "$NEEDLES" "$1" 2>/dev/null || true; }

W="$(mktemp -d)"
for img in password-manager-api:qa-t_d8d4dcc4 password-manager-web:qa-t_d8d4dcc4 password-manager-api:local password-manager-web:local; do
  docker history --no-trunc "$img" > "$W/h.txt"; docker image inspect "$img" > "$W/i.txt"
  h=$(count "$W/h.txt"); i=$(count "$W/i.txt")
  envkeys=$(docker image inspect "$img" --format '{{range .Config.Env}}{{println .}}{{end}}' | cut -d= -f1 | tr '\n' ' ')
  secretish=$(grep -a -c -i -E 'ARG .*(SECRET|KEY|TOKEN|PASSWORD)|ENV .*(SECRET|FAKE_KEY|JWT)' "$W/h.txt")
  [ "$h" = 0 ] && [ "$i" = 0 ] && [ "$secretish" = 0 ] && ok "$img history+inspect: 0 needle hits, 0 secret-named ARG/ENV; Env keys: $envkeys" || ko "$img history=$h inspect=$i secretish=$secretish"
done
for img in password-manager-api:qa-t_d8d4dcc4 password-manager-web:qa-t_d8d4dcc4; do
  d="$W/$(echo "$img" | tr ':/' '__')"; mkdir -p "$d"; docker save "$img" -o "$d/img.tar"; (cd "$d" && tar -xf img.tar)
  nl=0; hits=0; bad=""
  while IFS= read -r -d '' blob; do
    if tar -tf "$blob" >/dev/null 2>&1; then
      nl=$((nl+1))
      bad+=$(tar -tf "$blob" | grep -E '(^|/)\.env($|\.)|\.db$|\.sqlite3?$|(^|/)\.git/|(^|/)\.gitleaks|tests/evidence' | grep -v '\.env\.example$' | head -5 | tr '\n' ' ')
      mkdir -p "$d/x"; tar -xf "$blob" -C "$d/x" 2>/dev/null
    fi
  done < <(find "$d" -path '*/blobs/sha256/*' -type f -print0)
  hits=$(grep -r -a -l -F -f "$NEEDLES" "$d/x" 2>/dev/null | wc -l)
  [ "$hits" = 0 ] && [ -z "$bad" ] && ok "$img: $nl layers unpacked, 0 files contain a needle, no .env/.db/.git/evidence path" || ko "$img: layers=$nl hits=$hits paths=[$bad]"
done

echo "== positive control: an image that COPYs a planted .env must be caught by the same scan"
C="$(mktemp -d)"; cp "$NEEDLES" "$C/.env"; printf 'FROM alpine:latest\nCOPY .env /app/.env\n' > "$C/Dockerfile"
docker build -q -t pm-qa-canary:t_d8d4dcc4 "$C" >/dev/null
d="$W/canary"; mkdir -p "$d/x"; docker save pm-qa-canary:t_d8d4dcc4 -o "$d/img.tar"; (cd "$d" && tar -xf img.tar)
find "$d" -path '*/blobs/sha256/*' -type f | while read -r b; do tar -tf "$b" >/dev/null 2>&1 && tar -xf "$b" -C "$d/x" 2>/dev/null; done
ch=$(grep -r -a -l -F -f "$NEEDLES" "$d/x" | wc -l); cl=$(find "$d/x" -name .env | wc -l)
[ "$ch" -ge 1 ] && [ "$cl" -ge 1 ] && ok "canary image: $ch file(s) with needles, $cl .env path(s) found -> scan is not vacuous" || ko "canary not detected ($ch/$cl)"
docker image rm pm-qa-canary:t_d8d4dcc4 >/dev/null 2>&1 && echo "canary image removed" || echo "NOTE canary image pm-qa-canary:t_d8d4dcc4 left (rm refused)"

echo "== logs (api + web of pm-qa, current containers incl. the setup run made just before)"
for c in pm-qa-api-1 pm-qa-web-1; do
  docker logs "$c" > "$W/l.txt" 2>&1
  n=$(wc -l < "$W/l.txt"); h=$(count "$W/l.txt")
  jwt=$(grep -a -c -E 'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}' "$W/l.txt")
  bearer=$(grep -a -o -i -E '"authorization": *\[[^]]*\]' "$W/l.txt" | sort | uniq -c | tr '\n' ' ')
  bodyleak=$(grep -a -c -E '"(masterPassword|authKey|verifier|encryptedVault|ciphertext|password)"\s*:' "$W/l.txt")
  [ "$h" = 0 ] && [ "$jwt" = 0 ] && [ "$bodyleak" = 0 ] && ok "$c logs: $n lines, 0 needle hits, 0 JWT-shaped strings, 0 secret-bearing body fields; authorization logged as: ${bearer:-(not logged)}" || ko "$c logs: lines=$n hits=$h jwt=$jwt body=$bodyleak auth=$bearer"
done
echo "pass=$pass fail=$fail"
rm -rf "$W" "$C" "$NEEDLES"

#!/usr/bin/env bash
# QA (t_de894940, review round 1): independent real-image runs of the PR-head
# deploy/smoke/web-tls-modes.sh. Image built from `git archive` of the PR head,
# tagged pm-qa-de89-web:local (never the operator's password-manager-web:local).
#   control           -> expect exit 0, 10 PASS
#   qa-mut-hsts60     -> tls-internal.caddy sends a DIFFERENT HSTS value
#                        (max-age=60, not the operator value): the negative
#                        check must still FAIL "internal mode: HSTS sent"
#   qa-mut-csp-lower  -> operator CSP header renamed to X-CSP-Disabled: CSP check must FAIL
set -uo pipefail
REPO=$1 REV=$2 OUT=$3
BASE=pm-qa-de89-web:local
export PM_TLSCHECK_PORT=18555
W=$(mktemp -d)
mkdir -p "$OUT"
git -C "$REPO" archive "$REV" | tar -x -C "$W" || { echo "archive failed"; exit 2; }
SMOKE="$W/deploy/smoke/web-tls-modes.sh"
echo "rev=$(git -C "$REPO" rev-parse "$REV") smoke_sha256=$(sha256sum "$SMOKE" | cut -c1-64)" | tee "$OUT/meta.txt"
docker build -q -f "$W/deploy/web/Dockerfile" -t "$BASE" "$W" >"$OUT/build.txt" 2>&1 || { echo "build failed"; tail -20 "$OUT/build.txt"; exit 2; }
run() { # name image
	bash "$SMOKE" "$2" >"$OUT/$1.txt" 2>&1
	rc=$?
	echo "=== exit $rc" >>"$OUT/$1.txt"
	echo "$1: exit $rc | $(grep -c '^PASS' "$OUT/$1.txt") PASS, $(grep -c '^FAIL' "$OUT/$1.txt") FAIL"
	grep '^FAIL' "$OUT/$1.txt" | sed 's/^/    /'
}
mut() { # name file-in-image new-content-file
	d="$W/m-$1"; mkdir -p "$d"; cp "$3" "$d/file"
	printf 'FROM %s\nCOPY file %s\n' "$BASE" "$2" >"$d/Dockerfile"
	docker build -q -t "pm-qa-de89-$1:local" "$d" >/dev/null || { echo "$1 build failed"; return; }
	run "$1" "pm-qa-de89-$1:local"
	docker rmi "pm-qa-de89-$1:local" >/dev/null 2>&1
}
run control "$BASE"
cp "$W/deploy/web/tls-internal.caddy" "$W/ti.caddy"
echo 'header Strict-Transport-Security "max-age=60"' >>"$W/ti.caddy"
diff -u "$W/deploy/web/tls-internal.caddy" "$W/ti.caddy" | tail -n +3 >"$OUT/qa-mut-hsts60.diff"
mut qa-mut-hsts60 /etc/caddy/tls-internal.caddy "$W/ti.caddy"
docker run --rm --entrypoint cat "$BASE" /etc/caddy/csp.caddy >"$W/csp.orig" || { echo "csp read failed"; exit 2; }
sed 's/Content-Security-Policy/X-CSP-Disabled/' "$W/csp.orig" >"$W/csp.mut"
cmp -s "$W/csp.orig" "$W/csp.mut" && { echo "csp sed did not apply"; exit 2; }
diff -u "$W/csp.orig" "$W/csp.mut" | tail -n +3 | cut -c1-120 >"$OUT/qa-mut-csp-renamed.diff"
mut qa-mut-csp-renamed /etc/caddy/csp.caddy "$W/csp.mut"
docker rmi "$BASE" >/dev/null 2>&1 || true
rm -f "$W"/*.caddy "$W"/csp.*

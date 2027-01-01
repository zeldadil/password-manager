#!/usr/bin/env bash
# Mutation proof for t_de894940: after the here-string rewrite,
# deploy/smoke/web-tls-modes.sh still PASSes on the real web image, and each
# rewritten check FAILs when the image really is wrong.
#
# Usage: bash mutation-run.sh <repo-commit> <absolute-output-dir>
#
# The web image is built from a `git archive` export of <repo-commit> under
# the tag pm-tde894940-web:local (never password-manager-web:local, which the
# operator stack on the host uses). Mutants are thin images FROM that tag that
# overwrite one file under /etc/caddy or the refusal helper. Port 18444 (the
# script's default). The SMOKE script is always the one of <repo-commit>.
#
# Runs:
#   control, control-2, control-3   real image                         → exit 0
#   mut-hsts-internal   tls-internal.caddy also sends HSTS  (L56, negative) → exit 1
#   mut-no-hsts-operator tls-operator.caddy without HSTS    (L44)           → exit 1
#   mut-hsts-preload    operator HSTS "max-age=31536000; preload" (L44 exact) → exit 1
#   mut-no-csp          empty /etc/caddy/csp.caddy          (L45)           → exit 1
#   mut-refusal-msg     pm-site.sh says "startup rejected"  (L18, 5 checks) → exit 1
set -uo pipefail

COMMIT=$1
OUT=$2
REPO=$(git rev-parse --show-toplevel)
BASE=pm-tde894940-web:local
W="${TMPDIR:-/tmp}/tde89-mut-$$"
mkdir -p "$OUT" "$W/src"
git -C "$REPO" archive "$COMMIT" | tar -x -C "$W/src"
SMOKE="$W/src/deploy/smoke/web-tls-modes.sh"

echo "=== build ${BASE} from $(git -C "$REPO" rev-parse --short "$COMMIT")" >"$OUT/build.txt"
docker build -q -f "$W/src/deploy/web/Dockerfile" -t "$BASE" "$W/src" >>"$OUT/build.txt" 2>&1 || {
	echo "build failed, see $OUT/build.txt"; exit 2; }

run_smoke() { # $1 = name, $2 = image
	local name=$1 img=$2
	echo "=== run ${name}: $(date -u +%FT%TZ) image=${img} commit=$(git -C "$REPO" rev-parse --short "$COMMIT")" >"$OUT/${name}.txt"
	bash "$SMOKE" "$img" >>"$OUT/${name}.txt" 2>&1
	local rc=$?
	echo "=== exit ${rc}" >>"$OUT/${name}.txt"
	echo "${name}: exit ${rc} | $(grep -c '^PASS' "$OUT/${name}.txt") PASS, $(grep -c '^FAIL' "$OUT/${name}.txt") FAIL"
	grep '^FAIL' "$OUT/${name}.txt" | sed 's/^/    /'
}

mutant() { # $1 = name, $2 = file in the export (relative), $3 = path in image, $4 = sed expr
	local name=$1 rel=$2 dst=$3 expr=$4 d="$W/$1"
	mkdir -p "$d"
	cp "$W/src/$rel" "$d/file.orig"
	cp "$W/src/$rel" "$d/file"
	sed -i "$expr" "$d/file"
	diff -u "$d/file.orig" "$d/file" | sed "1,2s|$d/||" >"$OUT/${name}.diff"
	[ -s "$OUT/${name}.diff" ] || { echo "${name}: sed changed nothing"; return; }
	printf 'FROM %s\nCOPY file %s\n' "$BASE" "$dst" >"$d/Dockerfile"
	docker build -q -t "pm-tde894940-${name}:local" "$d" >/dev/null || { echo "${name}: build failed"; return; }
	run_smoke "$name" "pm-tde894940-${name}:local"
	docker rmi "pm-tde894940-${name}:local" >/dev/null 2>&1
}

run_smoke control "$BASE"
run_smoke control-2 "$BASE"
run_smoke control-3 "$BASE"

mutant mut-hsts-internal deploy/web/tls-internal.caddy /etc/caddy/tls-internal.caddy \
	'$a header >Strict-Transport-Security "max-age=31536000"'
mutant mut-no-hsts-operator deploy/web/tls-operator.caddy /etc/caddy/tls-operator.caddy \
	'/Strict-Transport-Security/d'
mutant mut-hsts-preload deploy/web/tls-operator.caddy /etc/caddy/tls-operator.caddy \
	's/"max-age=31536000"/"max-age=31536000; preload"/'
# csp.caddy is generated at build time: mutate a copy taken from the image.
docker run --rm --entrypoint cat "$BASE" /etc/caddy/csp.caddy >"$W/src/csp.caddy"
mutant mut-no-csp csp.caddy /etc/caddy/csp.caddy \
	's/^[[:space:]]*header.*Content-Security-Policy.*$/# CSP removed (mutant)/'
mutant mut-refusal-msg deploy/web/pm-site.sh /usr/local/lib/pm-site.sh \
	's/startup refused/startup rejected/'

docker rmi "$BASE" >/dev/null 2>&1 || true

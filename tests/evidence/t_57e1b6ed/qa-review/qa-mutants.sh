#!/usr/bin/env bash
# QA (t_57e1b6ed review r1) — independent mutation probes on PR #210 head cb10d2f.
# Usage: bash qa-mutants.sh <repo-root> <out-file>
set -u
ROOT="$1"; OUT="$2"
SRC="$ROOT/apps/services/api/src/client-ip.ts"
BAK="$(mktemp)"; cp "$SRC" "$BAK"
: > "$OUT"
ORIG="if (isCidr(entry) && Number(entry.slice(entry.indexOf('/') + 1)) === 0) {"

mut() { # name, python-free literal replace via perl, from-string, to-string
  local name="$1" from="$2" to="$3"
  FROM="$from" TO="$to" perl -0pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/' "$SRC"
  if cmp -s "$BAK" "$SRC"; then echo "$name: SED DID NOT APPLY" >> "$OUT"; return; fi
  (cd "$ROOT/apps/services/api" && npx vitest run tests/client-ip.unit.test.ts tests/auth/prelogin-trust-proxy.test.ts > "$OUT.$name.txt" 2>&1)
  local rc=$?
  local s; s="$(sed -E 's/\x1b\[[0-9;]*m//g' "$OUT.$name.txt" | grep -E '^ +Tests ' | tail -1)"
  local to; to="$(grep -c 'timed out' "$OUT.$name.txt")"
  local f; f="$(sed -E 's/\x1b\[[0-9;]*m//g' "$OUT.$name.txt" | grep -E '^ *(×|FAIL) ' | grep -oE '(client-ip.unit|prelogin-trust-proxy)[^>]*> [^>]*> .*' | sort -u | head -4 | tr '\n' ';')"
  if [ "$rc" -ne 0 ]; then echo "$name: KILLED rc=$rc timeouts=$to —$s | $f" >> "$OUT"; else echo "$name: SURVIVED —$s" >> "$OUT"; fi
  cp "$BAK" "$SRC"
}

(cd "$ROOT/apps/services/api" && npx vitest run tests/client-ip.unit.test.ts tests/auth/prelogin-trust-proxy.test.ts > "$OUT.Q0.txt" 2>&1); echo "Q0-baseline rc=$? $(sed -E 's/\x1b\[[0-9;]*m//g' "$OUT.Q0.txt" | grep -E '^ +Tests ' | tail -1)" >> "$OUT"

mut Q1-ipv6-only "$ORIG" "if (isCidr(entry) && isIPv6(entry.slice(0, entry.indexOf('/'))) && Number(entry.slice(entry.indexOf('/') + 1)) === 0) {"
mut Q2-wrong-prefix-1 "$ORIG" "if (isCidr(entry) && Number(entry.slice(entry.indexOf('/') + 1)) === 1) {"
mut Q3-generic-invalid-msg "must not contain a catch-all range ('\${entry}')" "contains an invalid entry ('\${entry}')"
mut Q4-entry-not-named "must not contain a catch-all range ('\${entry}')" "must not contain a catch-all range"
mut Q5-first-entry-only "$ORIG" "if (entry === entries[0] && isCidr(entry) && Number(entry.slice(entry.indexOf('/') + 1)) === 0) {"
mut Q6-string-compare-0 "$ORIG" "if (isCidr(entry) && entry.slice(entry.indexOf('/') + 1) === '0') {"
mut Q7-ipv4-mapped-skipped "$ORIG" "if (isCidr(entry) && !entry.includes('ffff') && Number(entry.slice(entry.indexOf('/') + 1)) === 0) {"
mut Q8-only-zero-address "$ORIG" "if (isCidr(entry) && /^(0\\.0\\.0\\.0|::)\\//.test(entry) && Number(entry.slice(entry.indexOf('/') + 1)) === 0) {"
mut Q9-lt1-equiv "$ORIG" "if (isCidr(entry) && Number(entry.slice(entry.indexOf('/') + 1)) < 1) {"
mut Q10-no-like-true "like 'true'. " ". "

if cmp -s "$BAK" "$SRC"; then echo "src restored: yes" >> "$OUT"; else echo "src restored: NO" >> "$OUT"; fi
cat "$OUT"

#!/usr/bin/env bash
# t_e8647881 — real-age controls for the `age-secret-key` rule of .gitleaks.toml.
#
#   A  the self-test generator produces REAL age identities: `age-keygen -y`
#      (age 1.1.1 from the ADR-015 backup image) derives a recipient from each
#      of 20 generated keys (it rejects a bad bech32 checksum or a wrong HRP);
#   B  qa's repro from t_148caf70: a key written by the real `age-keygen` is
#      flagged by the repo config (and was NOT by master's config);
#   C  lower-case form: does age accept `age-secret-key-1…`? (the rule, like
#      gitleaks' built-in one, is upper-case only — documented, not changed).
#
# Keys only live in a 0700 temp dir and are deleted at the end; gitleaks runs
# with --redact; nothing secret is printed.
# Usage: bash real-age-control.sh <backup-image> <gitleaks-bin> <master-config> <abs-out-file>
set -uo pipefail
img="$1"; gl="$2"; master_cfg="$3"; out="$4"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/t_e86-age-XXXXXX")"
trap 'find "$tmp" -type f -delete; find "$tmp" -depth -type d -empty -delete' EXIT
agekeygen() { docker run --rm -i --network none --entrypoint age-keygen "$img" "$@"; }

{
  echo "image: $img ($(docker image inspect -f '{{.Id}}' "$img"))"
  echo "age-keygen: $(agekeygen --version 2>&1)"
  echo "gitleaks: $("$gl" version)"
  echo

  ok=0; bad=0
  for i in $(seq 1 20); do
    node "$here/emit-age-identity.mjs" "$tmp/gen-$i.txt"
    pub=$(agekeygen -y < "$tmp/gen-$i.txt" 2>/dev/null)
    if [[ "$pub" =~ ^age1[02-9ac-hj-np-z]{58}$ ]]; then ok=$((ok + 1)); else bad=$((bad + 1)); fi
  done
  echo "A  generated identities accepted by age-keygen -y: $ok/20 (rejected: $bad)"

  # negative control for A: flip one payload char → age must reject it
  k=$(cat "$tmp/gen-1.txt"); c=${k:30:1}; [[ "$c" == Q ]] && r=P || r=Q
  printf '%s\n' "${k:0:30}$r${k:31}" > "$tmp/flip.txt"
  if agekeygen -y < "$tmp/flip.txt" > /dev/null 2>&1; then echo "A- one-char-flipped identity: ACCEPTED (unexpected)"; else echo "A- one-char-flipped identity: rejected by age-keygen -y (checksum is real)"; fi
  echo

  mkdir -p "$tmp/real"
  agekeygen > "$tmp/real/id.txt" 2>/dev/null
  echo "B  real age-keygen output: $(grep -c '^AGE-SECRET-KEY-1' "$tmp/real/id.txt") identity line"
  for cfg in "$repo/.gitleaks.toml" "$master_cfg"; do
    "$gl" dir "$tmp/real" -c "$cfg" --redact --no-banner -f json -r "$tmp/r.json" > /dev/null 2>&1; rc=$?
    n=$(grep -c '"RuleID"' "$tmp/r.json"); rules=$(grep -o '"RuleID": *"[^"]*"' "$tmp/r.json" | sort | uniq -c | tr -s ' ' | tr '\n' ';')
    echo "   config $(basename "$(dirname "$cfg")")/$(basename "$cfg") → exit $rc, $n finding(s) ${rules}"
  done
  echo

  tr 'A-Z' 'a-z' < "$tmp/gen-2.txt" > "$tmp/lower.txt"
  if agekeygen -y < "$tmp/lower.txt" > /dev/null 2>&1; then lc="ACCEPTED"; else lc="rejected"; fi
  mkdir -p "$tmp/lc"; cp "$tmp/lower.txt" "$tmp/lc/id.txt"
  "$gl" dir "$tmp/lc" -c "$repo/.gitleaks.toml" --redact --no-banner -f json -r "$tmp/r.json" > /dev/null 2>&1; rc=$?
  echo "C  lower-case identity: age-keygen -y $lc · repo config exit $rc, $(grep -c '"RuleID"' "$tmp/r.json") finding(s)"
} > "$out" 2>&1
cat "$out"

#!/usr/bin/env bash
# t_e8647881 — config mutants for the `age-secret-key` rule. Each mutant is a
# sed-edited COPY of .gitleaks.toml (the repo file is never touched); the
# self-test must FAIL on every mutant and PASS on the unmodified config.
# Usage: bash mutants.sh <gitleaks-bin> <abs-out-file>
set -uo pipefail
gl="$1"; out="$2"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
st="$repo/scripts/qa/gitleaks-config.selftest.mjs"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/t_e86-mut-XXXXXX")"
cfg="$repo/.gitleaks.toml"
re="AGE-SECRET-KEY-1\[02-9ACDEFGHJKLMNPQRSTUVWXYZ\]{58}"

mut() { # name, sed expression ('' = control)
  local name="$1" expr="$2" f="$tmp/$1.toml"
  if [[ -n "$expr" ]]; then sed -e "$expr" "$cfg" > "$f"; else cp "$cfg" "$f"; fi
  if [[ -n "$expr" ]] && cmp -s "$cfg" "$f"; then echo "$name: sed did not apply — INVALID"; return; fi
  GITLEAKS_BIN="$gl" node "$st" --config "$f" > "$tmp/$name.txt" 2>&1; rc=$?
  local fails; fails=$(grep '^FAIL' "$tmp/$name.txt" | cut -d' ' -f2 | tr '\n' ' ')
  if [[ -z "$expr" ]]; then verdict=$([[ $rc -eq 0 ]] && echo "PASS (control)" || echo "FAILED (control broken)")
  else verdict=$([[ $rc -ne 0 ]] && echo "KILLED" || echo "SURVIVED"); fi
  echo "$name: exit $rc → $verdict ${fails:+· failing cases: $fails}"
}

{
  echo "gitleaks $("$gl" version) · config $(sha256sum "$cfg" | cut -c1-16)…"
  mut M0-control ''
  mut M1-rule-removed '/^\[\[rules\]\]$/{N;/\nid = "age-secret-key"/{N;N;N;N;d}}'
  mut M2-charset-A-Z0-9 "s/$re/AGE-SECRET-KEY-1[A-Z0-9]{58}/"
  mut M3-length-50-58 "s/$re/AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{50,58}/"
  mut M4-length-59 "s/$re/AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{59}/"
  mut M5-charset-drop-0 "s/$re/AGE-SECRET-KEY-1[2-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}/"
  mut M6-wrong-keyword 's/^keywords = \["age-secret-key-1"\]/keywords = ["age1"]/'
  mut M7-lowercase-hrp "s/$re/age-secret-key-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}/"
} > "$out" 2>&1
echo "--- M1 config: [[rules]] blocks left = $(grep -c '^\[\[rules\]\]' "$tmp/M1-rule-removed.toml") (unmodified: $(grep -c '^\[\[rules\]\]' "$cfg")), age rule id present: $(grep -c '^id = "age-secret-key"' "$tmp/M1-rule-removed.toml")" >> "$out"
cat "$out"
find "$tmp" -type f -delete; rmdir "$tmp"

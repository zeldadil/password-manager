#!/usr/bin/env bash
set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv301; T="$D/p2-gsSAU0"; M="$T/mirror.git"
grep -o '"RuleID": *"[^"]*"\|"File": *"[^"]*"\|"Commit": *"[^"]*"\|"Date": *"[^"]*"' "$T/fh-branch.json" | sed 's/"[A-Za-z]*": *//; s/"//g' | paste - - - - | awk -F'\t' '{print substr($3,1,10), $4, $1, $2}' | sort | uniq -c
echo "== refs holding those commits"
grep -o '"Commit": *"[^"]*"' "$T/fh-branch.json" | sed 's/.*: *"//; s/"//' | sort -u | while read -r c; do echo "$c $(git -C "$M" for-each-ref --contains "$c" --format='%(refname:short)' | tr '\n' ' ')"; done

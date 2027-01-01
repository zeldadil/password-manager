#!/usr/bin/env bash
# t_72879f5b: checklist tally — every checklist case id appears exactly once in the CSV, then count by status.
set -eu
cd "$(dirname "$0")/../../.."
EV=tests/evidence/t_72879f5b
grep -oE '^\| (CRY|AUTH|LEAK|PERM|ORG|WEB|EXT|MIG)-[0-9]{2} ' tests/security/NEGATIVE_TEST_CHECKLIST.md | tr -d '| ' | sort > "$TMPDIR/ids-checklist.txt"
tail -n +2 "$EV/checklist-status.csv" | cut -d, -f1 | sort > "$TMPDIR/ids-csv.txt"
echo "checklist ids: $(wc -l < "$TMPDIR/ids-checklist.txt")  csv ids: $(wc -l < "$TMPDIR/ids-csv.txt")  unique csv: $(sort -u "$TMPDIR/ids-csv.txt" | wc -l)"
if diff "$TMPDIR/ids-checklist.txt" "$TMPDIR/ids-csv.txt"; then echo "id sets identical"; else echo "ID MISMATCH"; exit 1; fi
tail -n +2 "$EV/checklist-status.csv" | cut -d, -f2 | sort | uniq -c

#!/usr/bin/env bash
# QA t_9bf1a659: count Q4 facts across transcripts (for the README).
cd "$(dirname "$0")/evwt/tests/evidence/t_9bf1a659/transcripts" || exit 1
echo "== Q4 runs by file (landed, nav offset, page-timed?)"
for f in *.txt; do
  grep -h "QA-PROBE Q4 .* started before lock" "$f" | sed -E "s/.*landed=([^ ]*).*/$f landed=\1/"
done | sort | uniq -c
echo "== navigation offsets (app navigated at +N)"
grep -ho "app navigated at +[0-9]*" *.txt | grep -o "[0-9]*$" | sort -n | tr '\n' ' '; echo
echo "== page-timed runs (issue offsets) and how many issued between click and navigation"
grep -h "POST issue offsets" *.txt | grep -o "issued between click and navigation=[0-9]*" | sort | uniq -c
echo "== route-timed runs with nav timing"
grep -h "route-start offsets" *.txt | grep -o "started between click and navigation=[0-9]*" | sort | uniq -c
echo "== landed across all Q4 runs that have a navigation timestamp"
grep -h -A1 "app navigated" *.txt | grep -o "landed=[a-z/]*" | sort | uniq -c

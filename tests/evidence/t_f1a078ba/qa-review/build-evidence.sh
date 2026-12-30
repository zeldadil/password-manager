#!/usr/bin/env bash
# Build the QA evidence dir for t_f1a078ba review from scratch outputs.
set -u
D="$(cd "$(dirname "$0")" && pwd)"
E="$D/evidence"
mkdir -p "$E"
for f in 00-header 02-typecheck 04-impl-mutants-rerun 05-qa-mutants 06-q3-master-vs-pr 07-q3b-username-wins 09-scan-test-data; do
  sed -E "s#$D#<scratch>#g; s/\x1b\[[0-9;]*m//g" "$D/out/$f.txt" > "$E/$f.txt"
done
# full suite: keep summary + file list only (ANSI stripped)
sed -E "s#$D#<scratch>#g; s/\x1b\[[0-9;]*m//g" "$D/out/03-api-full.txt" | grep -E '^ +(✓|×|FAIL)|Test Files|Tests |exit=' > "$E/03-api-full-summary.txt"
sed -E "s#$D#<scratch>#g; s/\x1b\[[0-9;]*m//g" "$D/out/08-baseline-master-rerun.txt" | grep -E '^ +(×|✓)|Tests |restore' > "$E/08-baseline-master-rerun.txt"
{
  echo "CI run 52740581805 (pull_request, head 0ab70bc71c2db07d2aa3672c0c83d5c734810dd5), conclusion success"
  echo "unit job 163232671907 log sha256 $(sha256sum "$D/out/ci-unit.log" | cut -d' ' -f1)"
  sed -E 's/\x1b\[[0-9;]*m//g' "$D/out/ci-unit.log" | grep -E 'identifier-hygiene|api test:unit: +Tests' | sed -E 's/^[0-9TZ:.-]+ //'
  echo "integration job 163232672057 log sha256 $(sha256sum "$D/out/ci-int.log" | cut -d' ' -f1)"
  sed -E 's/\x1b\[[0-9;]*m//g' "$D/out/ci-int.log" | grep -E 'identifier-hygiene|api test:integration: +Tests' | sed -E 's/^[0-9TZ:.-]+ //'
} > "$E/10-ci-new-specs-ran.txt"
for s in qa-run.sh qa-mutants.sh q3-control.sh q3b.sh build-evidence.sh; do
  sed -E "s#$D#<scratch>#g" "$D/$s" > "$E/$s"
done
grep -rn "/home/" "$E" && echo "ABS PATH LEFT" || echo "no absolute paths"

#!/bin/bash
# Summarise the E2E step of a green job log: test count, per-project time, slowest tests, webServer start.
f=$1
grep -aE '\[(web-)?(chromium|firefox|webkit)\] ›' "$f" > /tmp/e2e-lines.$$ || true
echo "test lines: $(wc -l < /tmp/e2e-lines.$$)"
grep -aE 'passed|failed|skipped|flaky|Running [0-9]+ tests' "$f" | grep -avE '›' | cut -c1-200 | tail -8
echo "-- first / last test timestamp"
head -1 /tmp/e2e-lines.$$ | cut -c1-160
tail -1 /tmp/e2e-lines.$$ | cut -c1-160
echo "-- per project seconds (from (Xs)/(Xms) suffix)"
awk '{ if (match($0, /\[[a-z-]+\]/)) p=substr($0,RSTART+1,RLENGTH-2); t=0; if (match($0, /\(([0-9.]+)(m?s)\)$/)) { s=substr($0,RSTART+1,RLENGTH-2); if (s ~ /ms$/) t=s/1000; else if (s ~ /m$/) t=s*60; else t=s+0 } tot[p]+=t; n[p]++ } END { for (k in tot) printf "%-14s n=%3d %7.1fs\n", k, n[k], tot[k] }' /tmp/e2e-lines.$$ | sort
echo "-- slowest 12"
awk '{ t=0; if (match($0, /\(([0-9.]+)(m?s)\)$/)) { s=substr($0,RSTART+1,RLENGTH-2); if (s ~ /ms$/) t=s/1000; else t=s+0 } printf "%8.1f %s\n", t, substr($0, 30, 150) }' /tmp/e2e-lines.$$ | sort -rn | head -12
rm -f /tmp/e2e-lines.$$

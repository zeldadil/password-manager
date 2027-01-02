#!/bin/bash
# Stats over e2e-durations.tsv: green (success) e2e jobs only.
f=${1:-e2e-durations.tsv}
awk -F'\t' 'NR>1 && $6=="success" {
  e2e=""; inst="";
  n=split($8, parts, "; ");
  for (i=1;i<=n;i++) { split(parts[i], kv, "="); if (kv[1]=="E2E tests") e2e=kv[2]; if (kv[1] ~ /^Install Playwright/) inst=kv[2] }
  if (e2e!="") print "E2E", e2e; if (inst!="") print "INSTALL", inst; print "JOB", $7 }' "$f" > /tmp/st.$$
for k in E2E INSTALL JOB; do
  grep "^$k " /tmp/st.$$ | awk '{print $2}' | sort -n > /tmp/v.$$
  n=$(wc -l < /tmp/v.$$)
  med=$(awk -v n=$n 'NR==int((n+1)/2){print}' /tmp/v.$$)
  p90=$(awk -v n=$n 'NR==int(n*0.9+0.5){print}' /tmp/v.$$)
  echo "$k n=$n min=$(head -1 /tmp/v.$$) median=$med p90=$p90 max=$(tail -1 /tmp/v.$$) (E2E/INSTALL in s, JOB in min)"
done
echo "INSTALL > 120 s: $(grep '^INSTALL ' /tmp/st.$$ | awk '$2>120' | wc -l)"
echo "E2E step > 1500 s (25 min): $(grep '^E2E ' /tmp/st.$$ | awk '$2>1500' | wc -l)"
echo "green JOB > 15 min: $(grep '^JOB ' /tmp/st.$$ | awk '$2>=15' | wc -l)"
rm -f /tmp/st.$$ /tmp/v.$$

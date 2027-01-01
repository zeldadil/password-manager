set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/de89
mkdir -p "$D/out"
R=$D/r1
bash "$D/line-harness-tls.sh" "$R" 6765249774eeaed83a800076587680f4142686d5 70000 3000 > "$D/out/harness-master-70k.txt" 2>&1; echo "master70k rc=$?"
bash "$D/line-harness-tls.sh" "$R" 47f4380fad01f648f905f55d0e578b3a55f1ee49 70000 3000 > "$D/out/harness-pr-70k.txt" 2>&1; echo "pr70k rc=$?"
bash "$D/line-harness-tls.sh" "$R" 6765249774eeaed83a800076587680f4142686d5 1000 3000 > "$D/out/harness-master-1k.txt" 2>&1; echo "master1k rc=$?"
bash "$D/line-harness-tls.sh" "$R" 47f4380fad01f648f905f55d0e578b3a55f1ee49 1000 3000 > "$D/out/harness-pr-1k.txt" 2>&1; echo "pr1k rc=$?"
tail -n 20 "$D"/out/harness-*.txt

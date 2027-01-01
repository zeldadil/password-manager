#!/usr/bin/env bash
# QA probe (t_41f1c1ec review): is the archive that age decrypts the same file
# whose SHA-256 was checked against --expect-sha256? Runs INSIDE the backup
# image (real age 1.1.1, the PR's backup-cli.ts). Attacker model of ADR-015 §3:
# write access to PM_BACKUP_DIR only, plus the recipient PUBLIC key.
set -uo pipefail
cd /app/apps/services/api
W=/w; B=/b
N=${N:-20}
age-keygen -o $W/id.txt 2>/dev/null
PUB=$(age-keygen -y $W/id.txt)
mkdb() { node -e "const D=require('better-sqlite3');const d=new D('$1');d.exec(\"CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('$2')\");d.close()"; }
mkdb $W/genuine.db GENUINE
mkdb $W/forged.db FORGED
gzip -c $W/genuine.db | age -r "$PUB" -o $B/.g
gzip -c $W/forged.db  | age -r "$PUB" -o $B/.f
S=$(sha256sum $B/.g | awk '{print $1}')
echo "genuine archive sha256 = $S (the value the operator recorded)"
echo "forged  archive sha256 = $(sha256sum $B/.f | awk '{print $1}')"
marker() { node -e "const D=require('better-sqlite3');const d=new D('/data/pm.db',{readonly:true});console.log(d.prepare('SELECT v FROM marker').get().v);d.close()"; }
restore() {
  find /data -mindepth 1 -delete
  DATABASE_URL=/data/pm.db PM_BACKUP_TARGET=$B node --import tsx src/ops/backup-cli.ts restore --archive a.db.age --expect-sha256 "$S" < $W/id.txt > $W/out.txt 2>&1
  local rc=$?
  if [ $rc = 0 ]; then echo "restored:$(marker)"; elif grep -q 'SHA-256 mismatch' $W/out.txt; then echo "refused:sha"; else echo "other:rc=$rc:$(grep refused $W/out.txt | head -1)"; fi
}
echo "== control: genuine archive, no attacker"
ln -f $B/.g $B/a.db.age
echo "control -> $(restore)"
echo "== control: forged archive in place, no race"
ln -f $B/.f $B/a.db.age
echo "control -> $(restore)"
echo "== race: attacker flips a.db.age between genuine and forged (atomic rename), $N restores"
node -e "
const fs=require('fs');const B='$B';let i=0;
for(;;){const src=(i++%2)?B+'/.f':B+'/.g';try{fs.unlinkSync(B+'/.t')}catch{};fs.linkSync(src,B+'/.t');fs.renameSync(B+'/.t',B+'/a.db.age');}
" &
FLIP=$!
sleep 0.5
declare -A C
for i in $(seq 1 "$N"); do r=$(restore); C[$r]=$(( ${C[$r]:-0} + 1 )); done
kill $FLIP
for k in "${!C[@]}"; do echo "  $k : ${C[$k]}/$N"; done

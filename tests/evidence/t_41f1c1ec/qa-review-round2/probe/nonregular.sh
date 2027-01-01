#!/usr/bin/env bash
# QA probe round 2 (t_41f1c1ec): non-regular archives and an in-place writer, real age 1.1.1, PR backup-cli.ts.
#  a) FIFO named like an archive: restore must refuse promptly (O_NONBLOCK + fstat), not hang;
#  b) symlink to the genuine archive: refused (O_NOFOLLOW) even with the right SHA-256;
#  c) attacker REWRITES the same inode in place (no rename) during restores: every outcome must be either
#     GENUINE restored or a SHA-256 refusal — never FORGED;
#  d) private copy (.pm-restore-*.db.age) never left in /data after a refusal, and nothing new in /b.
set -uo pipefail
cd /app/apps/services/api
W=/w; B=/b
N=${N:-20}
age-keygen -o $W/id.txt 2>/dev/null
PUB=$(age-keygen -y $W/id.txt)
mkdb() { node -e "const D=require('better-sqlite3');const d=new D('$1');d.exec(\"CREATE TABLE marker(v TEXT); INSERT INTO marker VALUES ('$2')\");d.close()"; }
mkdb $W/genuine.db GENUINE; mkdb $W/forged.db FORGED
gzip -c $W/genuine.db | age -r "$PUB" -o $W/g.age
gzip -c $W/forged.db  | age -r "$PUB" -o $W/f.age
S=$(sha256sum $W/g.age | awk '{print $1}')
marker() { node -e "const D=require('better-sqlite3');const d=new D('/data/pm.db',{readonly:true});console.log(d.prepare('SELECT v FROM marker').get().v);d.close()"; }
restore() { # $1 archive name
  find /data -mindepth 1 -delete
  DATABASE_URL=/data/pm.db PM_BACKUP_TARGET=$B timeout 30 node --import tsx src/ops/backup-cli.ts restore --archive "$1" --expect-sha256 "$S" < $W/id.txt > $W/out.txt 2>&1
  local rc=$?
  if [ $rc = 0 ]; then echo "restored:$(marker)"; elif [ $rc = 124 ]; then echo "HUNG(timeout 30s)"; else echo "refused:rc=$rc:$(grep -m1 -oE 'refused.*|SHA-256 mismatch|not a regular file[^;]*' $W/out.txt)"; fi
}
echo "== a) FIFO"
mkfifo $B/fifo.db.age
t0=$(date +%s%N); r=$(restore fifo.db.age); t1=$(date +%s%N)
echo "fifo -> $r  ($(( (t1-t0)/1000000 )) ms)   data after: [$(ls -A /data | tr '\n' ' ')]"
rm -f $B/fifo.db.age
echo "== b) symlink to the genuine archive (right SHA-256)"
cp $W/g.age $W/elsewhere.age; ln -s $W/elsewhere.age $B/link.db.age
echo "symlink -> $(restore link.db.age)   data after: [$(ls -A /data | tr '\n' ' ')]"
rm -f $B/link.db.age
echo "== control: genuine regular file"
cp $W/g.age $B/a.db.age
echo "control -> $(restore a.db.age)"
echo "== c) attacker rewrites a.db.age IN PLACE (same inode, no rename), $N restores"
node -e "
const fs=require('fs');const g=fs.readFileSync('$W/g.age'),f=fs.readFileSync('$W/f.age');let i=0;
const fd=fs.openSync('$B/a.db.age','r+');
for(;;){const src=(i++%2)?f:g;fs.ftruncateSync(fd,0);fs.writeSync(fd,src,0,src.length,0);}
" &
W1=$!
sleep 0.5
declare -A C
for i in $(seq 1 "$N"); do r=$(restore a.db.age); C[$r]=$(( ${C[$r]:-0} + 1 )); done
kill $W1
for k in "${!C[@]}"; do echo "  $k : ${C[$k]}/$N"; done
echo "== d) leftovers"
echo "data dir after last run: [$(ls -A /data | grep -v '^pm\.db' | tr '\n' ' ')]  (expect no .pm-restore-*)"
echo "backup dir: [$(ls -A $B | tr '\n' ' ')]  (expect a.db.age only)"

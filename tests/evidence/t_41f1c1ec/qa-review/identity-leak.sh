#!/usr/bin/env bash
# QA probe (t_41f1c1ec review): does a restore with a WRONG identity file echo
# any of that file's content (age stderr is relayed by backup-cli)?
set -uo pipefail
cd /app/apps/services/api
W=/w; B=/b
age-keygen -o $W/id.txt 2>/dev/null
PUB=$(age-keygen -y $W/id.txt)
node -e "const D=require('better-sqlite3');const d=new D('$W/g.db');d.exec('CREATE TABLE t(x)');d.close()"
gzip -c $W/g.db | age -r "$PUB" -o $B/a.db.age
S=$(sha256sum $B/a.db.age | awk '{print $1}')
SECRET=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
KEY=$(grep '^AGE-SECRET-KEY-' $W/id.txt)
printf 'PRELOGIN_FAKE_KEY=x\nJWT_SECRET=%s\n' "$SECRET" > $W/env-as-identity
printf '%s\n' "$SECRET" > $W/bare-secret
printf '%sQ\n' "$KEY" > $W/typo-key          # private key with one extra char
printf '%s\n' "${KEY,,}" > $W/lower-key      # lower-cased private key
printf 'Public key: %s\n' "$PUB" > $W/pubkey-file
for f in env-as-identity bare-secret typo-key lower-key pubkey-file; do
  find /data -mindepth 1 -delete
  out=$(DATABASE_URL=/data/pm.db PM_BACKUP_TARGET=$B node --import tsx src/ops/backup-cli.ts restore --archive a.db.age --expect-sha256 "$S" < $W/$f 2>&1); rc=$?
  leak=no
  grep -qF -- "$SECRET" <<<"$out" && leak="YES(secret)"
  body=${KEY#AGE-SECRET-KEY-1}
  grep -qiF -- "${body:0:20}" <<<"$out" && leak="YES(key material)"
  msg=$(grep -o 'refused:.*' <<<"$out" | head -1 | sed "s/$SECRET/<SECRET>/g; s/${body}/<KEYBODY>/Ig; s/[A-Za-z0-9]\{40,\}/<LONGTOKEN>/g")
  echo "$f: rc=$rc leak=$leak | ${msg:0:200}"
done

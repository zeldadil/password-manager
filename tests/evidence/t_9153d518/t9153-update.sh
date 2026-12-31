#!/usr/bin/env bash
# t_9153d518 review round 1, item 2: run the setup.md §9.6 update commands
# (`git pull`, then `docker compose up -d --build`) in the throw-away clone used for
# the §9 verification. Same differences from the documented commands as
# t9153-up.sh (host constraints): -p pm-docs, port 28543, network override.
# The original .env had been removed after the first run. It is rebuilt here from
# the env of the running pm-docs containers (so the update does not change the
# secrets), mode 600, never printed, and removed again at the end.
# No secret value is printed.
set -uo pipefail
cd "$(dirname "$0")/pmv-t9153" || exit 2
C="docker compose -p pm-docs -f compose.yaml -f ../pmv-net.override.yaml"
IP=$(hostname -I | awk '{print $1}')
mask() { sed "s/${IP//./\\.}/<LAN-IP>/g"; }
getenv() { docker inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n "s/^$2=//p"; }

umask 077
cp .env.example .env && chmod 600 .env
J=$(getenv pm-docs-api-1 JWT_SECRET); P=$(getenv pm-docs-api-1 PRELOGIN_FAKE_KEY); S=$(getenv pm-docs-web-1 PM_SITE_ADDRESS)
sed -i "s#^PRELOGIN_FAKE_KEY=.*#PRELOGIN_FAKE_KEY=${P}#; s#^JWT_SECRET=.*#JWT_SECRET=${J}#; s#^PM_SITE_ADDRESS=.*#PM_SITE_ADDRESS=${S}#; s#^PM_HTTPS_PORT=.*#PM_HTTPS_PORT=28543#" .env
unset J P S
echo "== .env rebuilt: mode $(stat -c '%a' .env), PRELOGIN_FAKE_KEY <$(awk -F= '/^PRELOGIN_FAKE_KEY=/{print length(substr($0, index($0,"=")+1))}' .env) chars>, JWT_SECRET <$(awk -F= '/^JWT_SECRET=/{print length(substr($0, index($0,"=")+1))}' .env) chars>"

echo "== before"
echo "commit $(git log --oneline -1)"
$C ps --format '{{.Service}} {{.Status}} {{.Image}}'
for s in api web; do echo "$s container image $(docker inspect pm-docs-$s-1 --format '{{.Image}}' | cut -c1-19)"; done

echo "== \$ git pull"
git pull; echo "git pull exit=$?"
echo "commit $(git log --oneline -1)"

echo "== \$ $C up -d --build"
start=$(date +%s)
$C up -d --build > ../update-up.log 2>&1; rc=$?
echo "up exit=$rc after $(( $(date +%s) - start ))s"
grep -vE '^#[0-9]+ ' ../update-up.log | tail -n 8 | mask

echo "== after (waiting up to 90 s for healthy)"
for i in $(seq 1 45); do
	st=$($C ps --format '{{.Status}}' | grep -c healthy); [ "$st" = 2 ] && break; sleep 2
done
$C ps --format '{{.Service}} {{.Status}} {{.Image}}'
for s in api web; do echo "$s container image $(docker inspect pm-docs-$s-1 --format '{{.Image}}' | cut -c1-19)"; done
docker volume ls --format '{{.Name}}' | grep '^pm-docs_'
echo "== health: $(curl -sk "https://${IP}:28543/health" | cut -c1-40)..."

rm -f .env && echo "== .env removed"

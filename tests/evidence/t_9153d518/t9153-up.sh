#!/usr/bin/env bash
# t_9153d518 verification: the setup.md §9 / README Docker commands, in a throw-away
# clone of master fd9ccb9. Differences from the documented commands, forced by
# the host (the permanent stack holds project "password-manager", port 8443 and
# subnet 172.31.250.0/29): project -p pm-docs, port 28543, network override.
# No secret value is printed.
set -uo pipefail
cd "$(dirname "$0")/pmv-t9153" || exit 2
C="docker compose -p pm-docs -f compose.yaml -f ../pmv-net.override.yaml"
echo "== commit $(git log --oneline -1)"
cp .env.example .env && chmod 600 .env && stat -c '%a %n' .env
sed -i "s#^PRELOGIN_FAKE_KEY=.*#PRELOGIN_FAKE_KEY=$(openssl rand -base64 32)#; s#^JWT_SECRET=.*#JWT_SECRET=$(openssl rand -hex 32)#" .env
IP=$(hostname -I | awk '{print $1}')
sed -i "s#^PM_SITE_ADDRESS=.*#PM_SITE_ADDRESS=https://${IP}:28543#; s#^PM_HTTPS_PORT=.*#PM_HTTPS_PORT=28543#" .env
echo "== .env (secret values shown as their length only):"
grep -E '^(PM_|PRELOGIN|JWT)' .env | while IFS='=' read -r k v; do
	case $k in PRELOGIN_FAKE_KEY|JWT_SECRET) echo "$k=<${#v} chars>";; *) echo "$k=${v//$IP/<LAN-IP>}";; esac
done
git check-ignore -q .env && echo ".env is git-ignored"
echo "== $C up -d --build"
start=$(date +%s)
$C up -d --build > ../up.log 2>&1; echo "up exit=$? after $(( $(date +%s) - start ))s"
tail -n 4 ../up.log
$C ps --format '{{.Service}} {{.Status}} {{.Ports}}'

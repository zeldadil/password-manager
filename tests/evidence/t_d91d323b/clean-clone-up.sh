#!/usr/bin/env bash
# AC3 evidence (t_d91d323b): clean clone → `docker compose up -d --build` →
# the app answers through Caddy on https://<LAN-IP>:<port>. Synthetic secrets
# generated into the clone's .env (deleted with the clone), never printed.
# Port: 18443 on the agent host, because 8443 there is held by an unrelated
# `caddy reverse-proxy` process (root, not part of this repo).
set -uo pipefail
SRC=/home/sap/.hermes/kanban/workspaces/t_d91d323b/repo
IP=$(hostname -I | awk '{print $1}')
PORT=${PORT:-18443}
CL=$(mktemp -d)/clean
git clone -q "$SRC" "$CL" && cd "$CL" || exit 2
echo "== clean clone at $(git log --oneline -1)"
echo "== git status --short (empty = clean):"; git status --short
echo "== tracked .env* files (only .env.example allowed):"; git ls-files | grep -E '(^|/)\.env' || true
umask 077
cp .env.example .env
sed -i "s#^PM_SITE_ADDRESS=.*#PM_SITE_ADDRESS=https://${IP}:${PORT}#; s#^PM_HTTPS_PORT=.*#PM_HTTPS_PORT=${PORT}#" .env
sed -i "s#^PRELOGIN_FAKE_KEY=.*#PRELOGIN_FAKE_KEY=$(openssl rand -base64 32)#; s#^JWT_SECRET=.*#JWT_SECRET=$(openssl rand -hex 32)#" .env
echo "== git check-ignore .env: $(git check-ignore .env)"
echo "== docker compose up -d --build"
docker compose up -d --build > "$CL/../up.log" 2>&1; echo "up exit=$?"; tail -n 4 "$CL/../up.log"
for i in $(seq 1 30); do
	s=$(docker inspect password-manager-web-1 --format '{{.State.Health.Status}}' 2>/dev/null)
	[ "$s" = healthy ] && break; sleep 2
done
docker compose ps
echo "== curl https://${IP}:${PORT}/health"
curl -sk -D - "https://${IP}:${PORT}/health" | tr -d '\r'; echo
echo "== curl -I https://${IP}:${PORT}/vault (deep link)"
curl -sk -o /dev/null -D - "https://${IP}:${PORT}/vault" | tr -d '\r'
echo "== index.html served:"; curl -sk "https://${IP}:${PORT}/" | grep -o '<title>[^<]*</title>'
echo "== data volume + migrations"
docker compose exec -T api node -e "const D=require('better-sqlite3');const d=new D('/data/pm.db',{readonly:true});console.log('tables:',d.prepare(\"select count(*) n from sqlite_master where type='table'\").get().n,'migrations:',d.prepare('select count(*) n from __drizzle_migrations').get().n)"
echo "== down (keeps volume) / up again: data file survives"
docker compose exec -T api sh -c 'ls -l /data/pm.db | cut -d" " -f1,3,4,5'
docker compose down > /dev/null 2>&1; docker volume ls --format '{{.Name}}' | grep '^password-manager_'
docker compose up -d > /dev/null 2>&1; sleep 15
docker compose exec -T api sh -c 'ls -l /data/pm.db | cut -d" " -f1,3,4,5'
docker compose logs --no-color api | grep -E '^\S+\s+\| \[' | tail -n 4
echo "== runtime hardening"
docker inspect password-manager-api-1 --format 'api user={{.Config.User}} readonly={{.HostConfig.ReadonlyRootfs}} capdrop={{.HostConfig.CapDrop}} ports={{json .HostConfig.PortBindings}}'
docker inspect password-manager-web-1 --format 'web user={{.Config.User}} readonly={{.HostConfig.ReadonlyRootfs}} capdrop={{.HostConfig.CapDrop}} capadd={{.HostConfig.CapAdd}} ports={{json .HostConfig.PortBindings}}'
docker compose exec -T web sh -c 'echo "web process uid: $(id -u)"; ps -o user,comm | grep caddy'
echo "== image layers: no secret, no .env"
for img in password-manager-api:local password-manager-web:local; do
	n=$(docker history --no-trunc "$img" | grep -ciE 'JWT_SECRET=|PRELOGIN_FAKE_KEY=' || true)
	f=$(docker run --rm --entrypoint sh "$img" -c 'find / -xdev \( -name ".env" -o -name ".env.local" -o -name "*.db" \) 2>/dev/null | grep -v "^/proc" | wc -l')
	echo "$img: history secret assignments=$n, .env/.db files in image=$f"
done
echo "== api image: user, no toolchain, no package manager"
docker run --rm --entrypoint sh password-manager-api:local -c 'id; for b in python3 make g++ gcc cc npm npx corepack pnpm yarn; do command -v $b >/dev/null && echo "PRESENT $b" || echo "absent $b"; done; node --version'
docker image ls 'password-manager-*' --format '{{.Repository}}:{{.Tag}} {{.Size}}'
echo "== docker compose down -v (cleanup)"
docker compose down -v > /dev/null 2>&1; echo "down -v exit=$?"
cd / && rm -f "$CL/.env"

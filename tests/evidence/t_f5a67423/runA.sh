#!/usr/bin/env bash
# QA independent re-run of docs/development/setup.md (DOC-001f, t_f5a67423)
# Scenario A: brand-new user: empty HOME (cold pnpm store, no corepack cache,
# no pre-installed pnpm), PATH reduced to /usr/bin:/bin, nvm installed per its
# README, then setup.md §1/§2/§5/§7.1 executed in ONE shell, as written.
set -u
S=/home/sap/.hermes/profiles/qa/cache/scratch/t_f5a67423
H=$S/homeA
W=$S/A
mkdir -p "$H" "$W"
for v in $(env | sed -n 's/^\(npm_config_[^=]*\)=.*/\1/p'); do unset "$v"; done
unset PNPM_HOME COREPACK_HOME NVM_DIR NVM_BIN NODE_OPTIONS
export HOME="$H" PATH=/usr/bin:/bin
ms() { date +%s%N; }
step() {
  echo "\$ $*"
  local t0 t1 rc
  t0=$(ms)
  eval "$@" < /dev/null 2>&1
  rc=$?
  t1=$(ms)
  echo "[exit $rc, $(( (t1 - t0) / 1000000 )) ms]"
  echo
}
echo "start $(date -u +%FT%TZ)  HOME=$HOME  PATH=$PATH"
step 'command -v pnpm || echo "no pnpm on PATH"; ls -A "$HOME"'
# prerequisite: nvm (setup.md §1 "example using nvm"), installed the git way from its README
step 'git clone -q --depth 1 https://github.com/nvm-sh/nvm.git "$HOME/.nvm" && git -C "$HOME/.nvm" log -1 --format=%h'
export NVM_DIR="$HOME/.nvm"
cd "$W" || exit 1
# what a user's ~/.bashrc does after the nvm install (sourced outside the repo)
step '. "$NVM_DIR/nvm.sh"; nvm --version'
# setup.md §2
step 'git clone https://github.com/zeldadil/password-manager.git'
cd password-manager || exit 1
step 'git rev-parse HEAD; ls -d node_modules .env .env.local'
step 'nvm install'
step 'nvm use'
step 'node --version; command -v node'
step 'corepack enable'
step 'pnpm --version; command -v pnpm'
step 'pnpm install'
# setup.md §5 (twice: idempotency)
step 'pnpm --filter @password-manager/api migrate'
step 'pnpm --filter @password-manager/api migrate'
# setup.md §7.1
echo "\$ pnpm dev   (background, log in $W/devA.log)"
t0=$(ms)
setsid pnpm dev > "$W/devA.log" 2>&1 < /dev/null &
DEVPID=$!
api_ready=""; web_ready=""
for i in $(seq 1 600); do
  if [ -z "$api_ready" ] && grep -q 'listening at http://127.0.0.1:3000' "$W/devA.log"; then api_ready=$(( ($(ms) - t0) / 1000000 )); fi
  if [ -z "$web_ready" ] && grep -q 'Local:.*5173' "$W/devA.log"; then web_ready=$(( ($(ms) - t0) / 1000000 )); fi
  [ -n "$api_ready" ] && [ -n "$web_ready" ] && break
  sleep 0.2
done
echo "[api ready after ${api_ready:-TIMEOUT} ms, web ready after ${web_ready:-TIMEOUT} ms]"
echo
# setup.md §8 step 1 + reachability of the documented frontend URL
step 'curl -sS -i -w "\n[http %{http_code} %{time_total}s]\n" http://127.0.0.1:3000/health'
step "curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:3000/openapi.json"
step 'curl -sS -i -w "\n[http %{http_code} %{time_total}s]\n" http://localhost:5173/'
step "curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://localhost:5173/login"
step "curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://localhost:5173/src/main.tsx"
step 'grep -E "<title>|id=\"root\"|src/main.tsx" apps/web/index.html'
step "ss -ltnp | grep -E '127.0.0.1:(3000|5173)\\b'"
kill -TERM -- "-$DEVPID" 2>/dev/null
sleep 2
kill -KILL -- "-$DEVPID" 2>/dev/null
step "ss -ltnp | grep -E '127.0.0.1:(3000|5173)\\b' || echo 'ports released'"
echo "end $(date -u +%FT%TZ)"

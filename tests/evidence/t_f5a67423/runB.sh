#!/usr/bin/env bash
# Scenario B: brand-new user WITHOUT nvm, system-wide Node 22 in /usr/bin
# (setup.md says "If you already have Node 22, skip this step"). Checks D1:
# corepack enable and the documented fallback `npm install -g pnpm@9.12.0`.
set -u
S=/home/sap/.hermes/profiles/qa/cache/scratch/t_f5a67423
H=$S/homeB
mkdir -p "$H"
for v in $(env | sed -n 's/^\(npm_config_[^=]*\)=.*/\1/p'); do unset "$v"; done
unset PNPM_HOME COREPACK_HOME NVM_DIR NVM_BIN NODE_OPTIONS
export HOME="$H" PATH=/usr/bin:/bin
step() { echo "\$ $*"; eval "$@" < /dev/null 2>&1; echo "[exit $?]"; echo; }
echo "start $(date -u +%FT%TZ)  HOME=$HOME  PATH=$PATH"
step 'node --version; command -v node; ls -ld /usr/lib/node_modules /usr/bin; id -u'
step 'npm config get prefix'
step 'corepack enable 2>&1 | head -2'
step 'npm install -g pnpm@9.12.0 2>&1 | grep -E "code|path|Error:"'
step 'command -v pnpm || echo "no pnpm on PATH"'
echo "end $(date -u +%FT%TZ)"

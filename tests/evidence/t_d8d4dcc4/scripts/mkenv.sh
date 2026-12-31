#!/bin/bash
# Generate the throw-away synthetic .env of the QA clone (values never printed).
set -euo pipefail
cd "$(dirname "$0")/../repo"
LAN="$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')"
umask 077
PK="$(openssl rand -base64 32)"
JS="$(openssl rand -hex 32)"
cat > .env <<EOF
PM_SITE_ADDRESS=https://$LAN:28443
PM_HTTPS_PORT=28443
PRELOGIN_FAKE_KEY=$PK
JWT_SECRET=$JS
EOF
ls -l .env
echo "sha256(PRELOGIN_FAKE_KEY)=$(printf %s "$PK" | sha256sum | cut -c1-16)…  sha256(JWT_SECRET)=$(printf %s "$JS" | sha256sum | cut -c1-16)…"
git status --short

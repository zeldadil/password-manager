#!/bin/sh
# Entry point of the web image (ADR-012 §2): validate the site settings, then
# run Caddy in the foreground as PID 1.
set -eu
. /usr/local/lib/pm-site.sh
pm_site_env
echo "[web] site host ${PM_SITE_HOST}, TLS mode ${PM_TLS_MODE}"
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile

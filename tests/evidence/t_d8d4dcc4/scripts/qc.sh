#!/bin/bash
# QA compose wrapper (t_d8d4dcc4). Runs docker compose ONLY on project pm-qa of the
# QA clone; it can never address the live project "password-manager" (/home/sap/pm-deploy).
set -euo pipefail
cd "$(dirname "$0")/../repo"
P=pm-qa
[ "$P" = "pm-qa" ] || exit 99
case " $* " in *" -v "*|*"--volumes"*) [ "${ALLOW_V:-}" = 1 ] || { echo "refusing -v without ALLOW_V=1"; exit 98; } ;; esac
echo "+ docker compose -p $P -f compose.yaml -f ../ev/compose.qa.yaml $*"
exec docker compose -p "$P" -f compose.yaml -f ../ev/compose.qa.yaml "$@"

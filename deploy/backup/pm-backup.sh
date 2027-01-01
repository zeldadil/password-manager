#!/usr/bin/env bash
# Operator backup / restore of the Docker deployment — ADR-015 (t_41f1c1ec).
#
#   deploy/backup/pm-backup.sh backup
#       Hot, consistent, encrypted backup of pm.db into PM_BACKUP_DIR:
#       pm-backup-<UTC>-<schema>.db.age + .sha256 (mode 0600), retention
#       applied afterwards. Prints the archive's SHA-256: record it OFF this
#       host. Safe while the API runs. Schedule it daily (cron / systemd).
#
#   deploy/backup/pm-backup.sh restore --archive <file name in PM_BACKUP_DIR> \
#       --identity <age private key file> --expect-sha256 <recorded SHA-256>
#       Refuses while `api` is in any state but stopped (running, restarting,
#       paused), and when `docker compose ps` fails (stop it: docker compose
#       stop api). The
#       private key is streamed to the container's stdin, read by age only,
#       never copied. Restores into the pm_data volume (a fresh one after
#       `down -v`), then: docker compose up -d
#
# Run it from the deployment directory (where compose.yaml and .env are), or
# point Docker Compose at them with COMPOSE_FILE / COMPOSE_PROJECT_NAME /
# COMPOSE_ENV_FILES. Configuration in .env: PM_BACKUP_RECIPIENT (age public
# key(s)), PM_BACKUP_DIR (owner uid 10001, mode 0700, another disk),
# PM_BACKUP_KEEP_DAILY / PM_BACKUP_KEEP_WEEKLY (default 7 / 4).
#
# Exit: 0 done, 1 refused or failed, 2 usage.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
if [ -z "${COMPOSE_FILE:-}" ]; then
	cd "$ROOT"
fi

usage() {
	sed -n '2,/^# Exit:/s/^# \{0,1\}//p' "$0" >&2
	exit 2
}

compose() { docker compose "$@"; }
API_STATE=

api_running() {
	# ADR-015 §5 step 5, fail closed: an api container in ANY state other than
	# stopped (running, restarting, paused — which keeps serving the moved-aside
	# inode once unpaused —, removing…) blocks the restore, and so does a
	# `docker compose ps` that fails (we cannot tell, so we refuse).
	local states s
	if ! states=$(compose ps --all --format '{{.State}}' api); then
		echo "[pm-backup] refused: cannot check whether the api container runs (docker compose ps failed)" >&2
		exit 1
	fi
	for s in $states; do
		case "$s" in
		exited | created | dead) ;;
		*)
			API_STATE=$s
			return 0
			;;
		esac
	done
	return 1
}

cmd=${1:-}
[ -n "$cmd" ] || usage
shift

case "$cmd" in
backup)
	[ "$#" = 0 ] || usage
	exec docker compose --profile backup run --rm -T --no-deps backup backup
	;;
restore)
	archive='' identity='' sha=''
	while [ "$#" -gt 0 ]; do
		case "$1" in
		--archive) archive=${2:-}; shift 2 || usage ;;
		--identity) identity=${2:-}; shift 2 || usage ;;
		--expect-sha256) sha=${2:-}; shift 2 || usage ;;
		*) usage ;;
		esac
	done
	if [ -z "$archive" ] || [ -z "$identity" ] || [ -z "$sha" ]; then
		echo "[pm-backup] restore needs --archive, --identity and --expect-sha256" >&2
		usage
	fi
	if [ ! -f "$identity" ] || [ ! -r "$identity" ]; then
		echo "[pm-backup] refused: identity file not found or not readable" >&2
		exit 1
	fi
	# ADR-015 §5 step 5: never restore under a running API.
	if api_running; then
		echo "[pm-backup] refused: the api container is ${API_STATE}; stop it first: docker compose stop api" >&2
		exit 1
	fi
	exec docker compose --profile backup run --rm -T --no-deps backup \
		restore --archive "$archive" --expect-sha256 "$sha" <"$identity"
	;;
-h | --help | help)
	usage
	;;
*)
	usage
	;;
esac

#!/bin/sh
# Shared by docker-entrypoint.sh and healthcheck.sh (web image, ADR-012 §2).
# Derives PM_SITE_HOST and PM_TLS_MODE from the operator's settings, or exits
# non-zero with a message that names the variable (never a secret value).

pm_die() {
	echo "[web] startup refused: $*" >&2
	exit 1
}

pm_site_env() {
	[ -n "${PM_SITE_ADDRESS:-}" ] || pm_die "PM_SITE_ADDRESS must be set (for example https://192.0.2.10:8443)"

	case "$PM_SITE_ADDRESS" in
		https://*) rest=${PM_SITE_ADDRESS#https://} ;;
		*://*) pm_die "PM_SITE_ADDRESS must start with https:// (plain HTTP is never served)" ;;
		*) rest=$PM_SITE_ADDRESS ;;
	esac
	rest=${rest%%/*}
	case "$rest" in
		\[*\]*) host=${rest#\[}; host=${host%%\]*} ;; # [IPv6]:port
		*:*:*) host=$rest ;;                          # bare IPv6
		*) host=${rest%%:*} ;;                        # IPv4 / DNS name [:port]
	esac
	# Letters, digits, dots, hyphens and colons only: the value goes into the
	# Caddyfile, so nothing that could start a directive or a placeholder.
	case "$host" in
		'' | *[!A-Za-z0-9.:-]*) pm_die "PM_SITE_ADDRESS has an invalid host part" ;;
	esac
	PM_SITE_HOST=$host
	export PM_SITE_HOST

	if [ -n "${PM_TLS_CERT:-}" ] && [ -n "${PM_TLS_KEY:-}" ]; then
		[ -r "$PM_TLS_CERT" ] || pm_die "PM_TLS_CERT is not a readable file inside the container"
		[ -r "$PM_TLS_KEY" ] || pm_die "PM_TLS_KEY is not a readable file inside the container"
		PM_TLS_MODE=operator
	elif [ -n "${PM_TLS_CERT:-}" ] || [ -n "${PM_TLS_KEY:-}" ]; then
		pm_die "set both PM_TLS_CERT and PM_TLS_KEY, or neither (Caddy's internal CA)"
	else
		PM_TLS_MODE=internal
	fi
	export PM_TLS_MODE
}

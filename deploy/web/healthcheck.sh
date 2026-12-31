#!/bin/sh
# HEALTHCHECK of the web image: GET /health through Caddy's loopback-only
# health site (127.0.0.1:2080, never published) to the API upstream, and the
# TLS listener on 443 must accept connections. The TLS site itself is not
# requested from inside: busybox wget sends an SNI even for 127.0.0.1, which
# matches no certificate.
set -eu
wget -q -O /dev/null -T 3 "http://127.0.0.1:2080/health"
nc -z -w 3 127.0.0.1 443

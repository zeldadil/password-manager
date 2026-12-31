#!/bin/bash
# Non-vacuity control for the spoofed-XFF probe: exhaust the host's bucket, then
# send one prelogin from a different source (container on the default bridge).
LAN="$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')"
QA="https://$LAN:28443"
for i in $(seq 1 22); do curl -sk -o /dev/null -w '%{http_code} ' -X POST -H 'content-type: application/json' --data '{"identifier":"nobody@example.test"}' "$QA/auth/prelogin"; done; echo "<- host source, no XFF"
docker run --rm --network bridge alpine:latest sh -c "wget -S -T 5 -q -O- --no-check-certificate --header 'content-type: application/json' --post-data '{\"identifier\":\"nobody@example.test\"}' $QA/auth/prelogin 2>&1 | grep -E 'HTTP/' | head -1" | sed 's/^/container source: /'
echo "-- what Caddy saw as remote_ip for the last requests:"
docker logs --since 40s pm-qa-web-1 2>&1 | grep -o '"remote_ip": *"[^"]*"\|"client_ip": *"[^"]*"\|remote_ip=[^ ]*' | sort | uniq -c
docker logs --since 40s pm-qa-web-1 2>&1 | grep -i prelogin | tail -2 | cut -c1-400

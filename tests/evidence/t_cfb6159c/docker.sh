#!/usr/bin/env bash
set -uo pipefail
R=<scratch>
cd "$R/clone"
docker version --format 'engine {{.Server.Version}}'
docker compose version
echo "default driver: $(docker info --format '{{.LoggingDriver}}')"
test -e /etc/docker/daemon.json && echo "daemon.json present" || echo "daemon.json absent"
IMG=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -v '<none>' | grep -i -E 'alpine|busybox|node' | head -1)
echo "probe image: $IMG"
C1=$(docker run -d --rm "$IMG" sleep 8)
echo "no opts: $(docker inspect --format '{{json .HostConfig.LogConfig}}' "$C1")"
C2=$(docker run -d --rm --log-opt max-size=10m --log-opt max-file=3 "$IMG" sleep 8)
echo "with opts: $(docker inspect --format '{{json .HostConfig.LogConfig}}' "$C2")"
echo "## compose config: logging block per file set"
cat > "$R/logging.override.yaml" <<'EOF'
# logging.override.yaml (example values: pick the sizes that fit your disk)
services:
  api:
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
EOF
# override copied verbatim from the doc block below is diffed to prove it is the same text
awk '/^  # logging.override.yaml/{f=1} f{print} f&&/max-file: "3"/{exit}' docs/development/setup.md | sed 's/^  //' > "$R/override-from-doc.yaml"
diff "$R/override-from-doc.yaml" "$R/logging.override.yaml" && echo "override text identical to doc"
cp .env.example "$R/env.probe"
sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|; s|^PRELOGIN_FAKE_KEY=.*|PRELOGIN_FAKE_KEY=$(openssl rand -base64 32)|" "$R/env.probe"
echo "-- compose.yaml alone: logging keys under api"
docker compose --env-file "$R/env.probe" -f compose.yaml config 2>/dev/null | grep -n -A5 'logging:' || echo "(no logging block)"
echo "-- compose.yaml + override"
docker compose --env-file "$R/env.probe" -f compose.yaml -f "$R/logging.override.yaml" config 2>/dev/null | grep -A5 'logging:'
echo "-- --no-log-prefix accepted"
docker compose logs --help | grep -c -- '--no-log-prefix'
sleep 9

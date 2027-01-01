#!/usr/bin/env bash
# QA probes t_8ec891a1 on the PR head image (independent of the implementer's probe-run.sh).
set -uo pipefail
cd "$(dirname "$0")/repo"
echo "== HEAD $(git rev-parse HEAD)"
echo "== compose.yaml api service block: read_only / healthcheck-related lines"
awk '/^  api:/{f=1} /^  web:/{f=0} f' compose.yaml | grep -nE 'read_only|tmpfs|healthcheck|DATABASE_URL|pm_data|user:|command:|entrypoint:'
docker build -q -f apps/services/api/Dockerfile -t qa-t8ec-probe:local . >/dev/null 2>&1; echo "build rc=$?"
echo "== image CMD / User / perms of start script"
docker image inspect -f '{{json .Config.Cmd}} user={{.Config.User}}' qa-t8ec-probe:local
docker run --rm --entrypoint sh qa-t8ec-probe:local -c 'stat -c "%a %U:%G %n" /usr/local/bin/pm-api-start /data'
D=$(mktemp -d "${TMPDIR}/qa-p2-XXXX")
echo "== P2 bind-mount dir owned by $(id -u) (not 10001), mode 0755 -> expect refusal exit 1"
chmod 0755 "$D"
docker run --rm --read-only --tmpfs /tmp -v "$D:/data" qa-t8ec-probe:local; echo "exit $?"
echo "== P2b same dir mode 0777 (writable by 10001 but not owned) -> expect refusal exit 1"
chmod 0777 "$D"
docker run --rm --read-only --tmpfs /tmp -v "$D:/data" qa-t8ec-probe:local; echo "exit $?"
echo "   files left in dir: $(ls -A "$D" | wc -l)"
chmod 0755 "$D"
echo "== P3 fresh named volume, read-only rootfs, no secrets: umask+chmod+migrations run, server refuses"
V=qa-t8ec-probe-vol-$$
docker volume create "$V" >/dev/null
docker run --rm --read-only --tmpfs /tmp -v "$V:/data" qa-t8ec-probe:local 2>&1 | grep -E 'migrat|startup refused' | head -3
docker run --rm -v "$V:/data" --entrypoint sh qa-t8ec-probe:local -c 'stat -c "%a %u:%g %n" /data /data/*'
echo "== P5 a backup SUBDIRECTORY in /data (0700, as umask 077 would create) -> does smoke 1c's /data/* rule accept it?"
docker run --rm -v "$V:/data" --entrypoint sh qa-t8ec-probe:local -c 'umask 077; mkdir /data/backups; stat -c "%a %u:%g %n" /data/backups'
echo "   (1c requires mode 600 for every /data/* entry, so a 700 directory would be reported FAIL)"
docker volume rm "$V" >/dev/null
rmdir "$D"
docker rmi qa-t8ec-probe:local >/dev/null 2>&1 || true
echo "== done"

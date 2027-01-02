#!/usr/bin/env bash
# e2e-in-image.sh — t_4141f45e. Run one command inside the pinned Playwright image.
#
# The CI e2e-engine jobs (and visual-baselines.yml) install the workspace on the runner
# as every other job does — better-sqlite3 has no prebuilt binary for our Node and is
# compiled there, which needs the runner's make/g++ that the Playwright image does not
# have — and then run Playwright inside the image, which carries the three browsers and
# their system libraries. So no `playwright install --with-deps` (apt) on the critical
# path.
#
# The container sees the runner's files at the same absolute paths: $HOME (workspace,
# $RUNNER_TEMP with the job-summary file, pnpm and its store) read-write, and the
# runner's Node toolcache read-only, so the native modules built on the runner run
# against the same Node inside. The image's Ubuntu release must match the runner's
# (`-resolute` = Ubuntu 26.04 = ubuntu-latest in 2027-01) so those modules find the same
# glibc. It runs as the runner user, so everything it writes stays the runner's.
#
# usage: PLAYWRIGHT_IMAGE=<ref@sha256:…> bash scripts/qa/e2e-in-image.sh <command> [args…]
# PLAYWRIGHT_IMAGE is pinned (tag + digest) in the workflow `env:` — see the ci.yml comment.
set -euo pipefail

: "${PLAYWRIGHT_IMAGE:?PLAYWRIGHT_IMAGE is not set (pinned in the workflow env, see ci.yml)}"
case "$PLAYWRIGHT_IMAGE" in
  mcr.microsoft.com/playwright:v*@sha256:*) ;;
  *) echo "PLAYWRIGHT_IMAGE must be mcr.microsoft.com/playwright:v<version>-<ubuntu>@sha256:<digest> (got: $PLAYWRIGHT_IMAGE)" >&2; exit 2 ;;
esac
[ "$#" -gt 0 ] || { echo "usage: e2e-in-image.sh <command> [args…]" >&2; exit 2; }

node_bin="$(command -v node)"
pnpm_bin="$(command -v pnpm)"
tool_cache="${RUNNER_TOOL_CACHE:-/opt/hostedtoolcache}"
case "$node_bin" in
  "$tool_cache"/*) ;;
  *) echo "node ($node_bin) is not in the runner toolcache ($tool_cache): this wrapper is meant for CI (actions/setup-node)" >&2; exit 2 ;;
esac
case "$PWD" in
  "$HOME"/*) ;;
  *) echo "the workspace ($PWD) is not under \$HOME ($HOME), so it would not be mounted" >&2; exit 2 ;;
esac
case "$pnpm_bin" in
  "$HOME"/* | "$tool_cache"/*) ;;
  *) echo "pnpm ($pnpm_bin) is neither under \$HOME nor in the toolcache, so it would not be mounted" >&2; exit 2 ;;
esac
# Generic font families → Liberation (has a Bold face); see the comment in the file.
fonts_conf="$PWD/tests/e2e/support/fontconfig/fonts.conf"
[ -f "$fonts_conf" ] || { echo "missing $fonts_conf (run from the repository root)" >&2; exit 2; }

exec docker run --rm --init --ipc=host \
  --user "$(id -u):$(id -g)" \
  -v "$HOME:$HOME" \
  -v "$tool_cache:$tool_cache:ro" \
  -w "$PWD" \
  -e HOME \
  -e PATH="$(dirname "$node_bin"):$(dirname "$pnpm_bin"):/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
  -e FONTCONFIG_FILE="$fonts_conf" \
  -e CI -e GITHUB_ACTIONS -e GITHUB_STEP_SUMMARY -e GITHUB_WORKSPACE \
  -e E2E_BLOB_NAME -e E2E_API_PORT -e E2E_CLOCK_PORT -e E2E_WEB_PORT \
  -e PLAYWRIGHT_IMAGE \
  "$PLAYWRIGHT_IMAGE" "$@"

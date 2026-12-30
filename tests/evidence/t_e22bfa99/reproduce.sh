#!/usr/bin/env bash
# t_e22bfa99 — reproduce the analysis, the race and the 20-run loops.
#
# Usage (from the repo root, Node 22, `pnpm install --frozen-lockfile` done,
# Playwright Chromium installed):
#   bash tests/evidence/t_e22bfa99/reproduce.sh trace <dir-with-unzipped-trace>
#   bash tests/evidence/t_e22bfa99/reproduce.sh probe            # race forced, this checkout
#   bash tests/evidence/t_e22bfa99/reproduce.sh probe-master     # race forced, master 5b25edf harness
#   bash tests/evidence/t_e22bfa99/reproduce.sh probe-old-helper # race forced, master helper + this harness
#   bash tests/evidence/t_e22bfa99/reproduce.sh loop             # 20 x dark + 20 x light
#   bash tests/evidence/t_e22bfa99/reproduce.sh spec20           # the real spec tests, --repeat-each=20
#   bash tests/evidence/t_e22bfa99/reproduce.sh nc-a | nc-b      # negative controls (must go RED)
#
# Ports default to 33xx/43xx so a run does not collide with another worker on
# 3210/3211/4210 (override with E2E_API_PORT / E2E_CLOCK_PORT / E2E_WEB_PORT).
# The probe and loop specs are copied into tests/e2e/web/ for the run and removed after.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/../../.."
export E2E_API_PORT="${E2E_API_PORT:-3390}" E2E_CLOCK_PORT="${E2E_CLOCK_PORT:-3391}" E2E_WEB_PORT="${E2E_WEB_PORT:-4390}"
MASTER=5b25edf3a951a9bf2e70b5ba5d389eb18f7e7beb
mode="${1:-}"

cleanup() {
  rm -f tests/e2e/web/qa-probe-t_e22bfa99.spec.ts tests/e2e/web/qa-loop-t_e22bfa99.spec.ts
  if [ -n "${RESTORE:-}" ]; then
    git checkout HEAD -- tests/e2e/web/support/axe.ts tests/e2e/web/support/fixtures.ts
  fi
  if [ -n "${RESTORE_THEME:-}" ]; then
    git checkout HEAD -- apps/web/src/theme.css
  fi
}
trap cleanup EXIT

case "$mode" in
  trace)
    tr="${2:?unzipped trace.zip directory}"
    python3 "$here/trace-call-log.py" "$tr" 31500 31650
    python3 "$here/trace-dom-states.py" "$tr" 31500 31650
    python3 "$here/trace-network.py" "$tr"
    ;;
  probe | probe-master | probe-old-helper)
    if [ "$mode" = probe-master ]; then
      RESTORE=1
      git checkout "$MASTER" -- tests/e2e/web/support/axe.ts tests/e2e/web/support/fixtures.ts
    fi
    [ "$mode" = probe-old-helper ] && export QA_PROBE_OLD_HELPER=1
    cp "$here/qa-probe-t_e22bfa99.spec.ts" tests/e2e/web/
    QA_PROBE=1 npx playwright test --project=web-chromium tests/e2e/web/qa-probe-t_e22bfa99.spec.ts --reporter=line || true
    ;;
  loop)
    cp "$here/qa-loop-t_e22bfa99.spec.ts" tests/e2e/web/
    npx playwright test --project=web-chromium tests/e2e/web/qa-loop-t_e22bfa99.spec.ts --reporter=line
    ;;
  spec20)
    npx playwright test --project=web-chromium tests/e2e/web/a11y-axe.spec.ts \
      -g "authenticated routes|light theme" --repeat-each=20 --reporter=line
    ;;
  nc-a | nc-b)
    # Negative controls, loop with 2 iterations per theme; each must go RED.
    #   nc-a: the real stylesheet's --foreground pushed near the background (both themes)
    #   nc-b: the harness's deliberate color-contrast mutation turned into a no-op
    if [ "$mode" = nc-a ]; then
      RESTORE_THEME=1
      sed -i 's/  --foreground: #e6edf3;/  --foreground: #30363d;/; s/  --foreground: #1f2328;/  --foreground: #e6e8eb;/' apps/web/src/theme.css
      git diff --stat -- apps/web/src/theme.css
    else
      RESTORE=1
      sed -i 's/      document.adoptedStyleSheets = \[...document.adoptedStyleSheets, sheet\];/      void sheet; \/\/ NEGATIVE CONTROL: mutation disabled/' tests/e2e/web/support/axe.ts
      grep -c "NEGATIVE CONTROL" tests/e2e/web/support/axe.ts
    fi
    cp "$here/qa-loop-t_e22bfa99.spec.ts" tests/e2e/web/
    QA_LOOP_ITERATIONS=2 npx playwright test --project=web-chromium tests/e2e/web/qa-loop-t_e22bfa99.spec.ts --reporter=line || true
    ;;
  *)
    sed -n '2,17p' "$0"
    exit 2
    ;;
esac

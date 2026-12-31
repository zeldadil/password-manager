#!/bin/bash
# Summarise the Playwright JSON reports per engine (no secrets: reads status fields only).
cd "$(dirname "$0")"
for f in report-setup.json report-verify.json report-setup2.json report-control.json; do
  echo "$f lan-ip-occurrences=$(grep -c '192\.168\.' "$f")"
  python3 - "$f" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
def walk(s):
    for sp in s.get("specs", []):
        for t in sp["tests"]:
            res = t["results"][-1] if t["results"] else {}
            print(f"  {t['projectName']}: status={t['status']} result={res.get('status')} duration_ms={res.get('duration')}")
    for c in s.get("suites", []): walk(c)
for s in r["suites"]: walk(s)
print("  stats:", json.dumps(r.get("stats", {})))
PY
done

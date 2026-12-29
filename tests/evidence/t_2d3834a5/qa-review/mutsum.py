#!/usr/bin/env python3
import json, os, re, glob
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
res = json.load(open(os.path.join(D, "mutation-results.json")))
for r in res:
    txt = open(os.path.join(D, f"mut-{r['id']}.txt")).read()
    failing = sorted(set(re.findall(r"FAIL\s+(\S+\.test\.tsx?) > (.+?)(?:\s\d+ms)?$", txt, re.M)))
    print(f"{r['id']}: killed={r.get('killed')} unit_rc={r['unit_rc']} integ_rc={r['integ_rc']} timeouts={r['unit']['timeouts']+r['integ']['timeouts']}")
    for f, t in failing[:6]:
        print(f"    FAIL {f} > {t[:150]}")

#!/usr/bin/env python3
"""t_4141f45e — summary statistics of green-runs.tsv / old-e2e-reference.tsv (printed, pasted in README §3)."""
import statistics, sys, re
D = "tests/evidence/t_4141f45e/"
old = [l.split("\t") for l in open(D + "old-e2e-reference.tsv").read().splitlines()[1:] if l.strip()]
job = sorted(int(r[3]) for r in old); step = sorted(int(r[4]) for r in old); inst = sorted(int(r[5]) for r in old)
print(f"old single e2e job, {len(old)} green master runs: job {job[0]}–{job[-1]} s median {statistics.median(job)} s; "
      f"E2E tests step {step[0]}–{step[-1]} s median {statistics.median(step)}; browser install {inst[0]}–{inst[-1]} s")
walls, runwalls = [], []
per = {}
for l in open(D + "green-runs.tsv"):
    f = l.rstrip("\n").split("\t")
    if f[0] == "wall":
        walls.append(int(re.search(r"(\d+) s", f[1]).group(1))); runwalls.append(int(re.search(r"(\d+) s", f[2]).group(1)))
    elif f[0].startswith("e2e"):
        d = dict(kv.split("=") for kv in f[5].split() if "=" in kv and "/" in kv)
        per.setdefault(f[0], []).append((int(f[4]), {k: int(v.split("/")[0]) for k, v in d.items()}))
print(f"new e2e check wall (first engine start -> e2e end), {len(walls)} green runs: {walls} median {statistics.median(walls)} s")
print(f"new run start -> e2e end: {runwalls} median {statistics.median(runwalls)} s")
for name, rows in sorted(per.items()):
    jobs = [r[0] for r in rows]; tests = [r[1].get("tests") for r in rows]; pull = [r[1].get("pull") for r in rows]
    print(f"  {name:22} job {jobs}  tests {tests}  pull {pull}")
print(f"speed-up (median job/check): {statistics.median(job)/statistics.median(walls):.2f}x")

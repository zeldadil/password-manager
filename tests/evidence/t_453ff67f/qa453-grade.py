import json, sys, re
src = open(sys.argv[1]).read().splitlines()
res = json.load(open(sys.argv[2]))
msgs = res[0]["messages"] if res else []
by = {}
for m in msgs:
    by.setdefault(m["line"], []).append(m)
ok = bad = 0
for i, line in enumerate(src, 1):
    t = re.search(r"// (EXPECT-ERR|EXPECT-OK|INFO) (.*)$", line)
    if not t:
        continue
    kind, desc = t.groups()
    rules = sorted({m.get("ruleId") or "parse" for m in by.get(i, []) if m["severity"] == 2 and m.get("ruleId") in ("no-restricted-imports", "no-restricted-syntax")})
    other = sorted({m.get("ruleId") or "fatal" for m in by.get(i, []) if m.get("ruleId") not in ("no-restricted-imports", "no-restricted-syntax")})
    got = "ERR" if rules else "OK"
    adr = all("ADR-013 §2.3" in m["message"] for m in by.get(i, []) if m.get("ruleId") in ("no-restricted-imports", "no-restricted-syntax"))
    if kind == "INFO":
        verdict = "INFO"
    else:
        exp = kind.split("-")[1]
        verdict = "as-expected" if exp == got else "MISMATCH"
        ok += verdict == "as-expected"; bad += verdict == "MISMATCH"
    print(f"L{i:02d} {verdict:11s} got={got:3s} rules={','.join(rules) or '-'} adr013msg={adr} other={','.join(other) or '-'} :: {desc}")
fatal = [m for m in msgs if m.get("fatal")]
print(f"SUMMARY as-expected={ok} mismatch={bad} fatal={len(fatal)}")

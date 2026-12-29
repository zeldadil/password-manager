#!/usr/bin/env python3
"""Apply / restore one mutant from qa-mutants.py (exactly one match asserted)."""
import sys, pathlib, importlib.util
spec = importlib.util.spec_from_file_location("m", pathlib.Path(__file__).with_name("qa-mutants.py"))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
mid, action = sys.argv[1], sys.argv[2]
_, path, old, new, _ = next(x for x in m.MUTANTS if x[0] == mid)
p = pathlib.Path(path)
bk = pathlib.Path(__file__).with_name(f".{mid}.orig")
if action == "apply":
    text = p.read_text()
    assert text.count(old) == 1, "mutant must match exactly once"
    bk.write_bytes(p.read_bytes())
    p.write_text(text.replace(old, new, 1))
else:
    p.write_bytes(bk.read_bytes())
    bk.unlink()

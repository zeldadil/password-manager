#!/usr/bin/env python3
"""QA t_453ff67f r2 — mutation check of each element added in b911739.
Applies one mutation at a time to apps/web/eslint.config.mjs, lints mut-probe.ts (copied into src/),
and reports which lines carry an ADR-013 error. Restores the config after every run."""
import json, os, shutil, subprocess, sys

WEB, PROBE, OUT = (os.path.abspath(a) for a in sys.argv[1:4])
cfg = os.path.join(WEB, 'eslint.config.mjs')
orig = open(cfg, encoding='utf-8').read()
dst = os.path.join(WEB, 'src', 'qaMutProbe.tmp.ts')
shutil.copy(PROBE, dst)
FORBID = list(range(3, 13)); ALLOW = list(range(13, 21))

MUTANTS = {
  'BASELINE': [],
  'M1_drop_bare_dir_pattern': [("group: ['**/packages/crypto', '**/packages/crypto/**']", "group: ['**/packages/crypto/**']")],
  'M2_drop_exprfree_template_selector': [("selector: `ImportExpression > TemplateLiteral.source[expressions.length=0][quasis.0.value.cooked=/${re}/]`", "selector: `ImportExpression > TemplateLiteral.source[expressions.length=0][quasis.0.value.cooked=/${re}QA_NEVER_MATCHES/]`")],
  'M3_drop_prefix_selectors': [("selector: `ImportExpression > TemplateLiteral.source[expressions.length>0][quasis.0.value.cooked=/${re}/]`", "selector: `ImportExpression > TemplateLiteral.source[expressions.length>0][quasis.0.value.cooked=/${re}QA_NEVER_MATCHES/]`")],
  'M4_drop_dyn_reldir_regex': [("  ['(^|\\\\x2F)packages\\\\x2Fcrypto(\\\\x2F.*)?$', ADR_013_MESSAGE],\n", "")],
  'M5_allowlist_lookahead_no_anchor': [("(?!(client|kdf-params)$)", "(?!(client|kdf-params))")],
  'M6_drop_prefix_reldir': [("  ['(^|\\\\x2F)packages\\\\x2Fcrypto(\\\\x2F|$)', ADR_013_MESSAGE],\n", "")],
}
res = []
try:
  for name, subs in MUTANTS.items():
    src = orig
    ok = True
    for a, b in subs:
      if src.count(a) != 1:
        ok = False; break
      src = src.replace(a, b)
    if not ok:
      res.append(f'{name} SED DID NOT APPLY'); continue
    open(cfg, 'w', encoding='utf-8').write(src)
    p = subprocess.run(['npx', 'eslint', '-f', 'json', 'src/qaMutProbe.tmp.ts'], cwd=WEB, capture_output=True, text=True)
    if not p.stdout.strip():
      res.append(f'{name} ESLINT NO OUTPUT exit={p.returncode} stderr={p.stderr[:400]!r}'); continue
    data = json.loads(p.stdout)
    lines = sorted({m['line'] for m in data[0]['messages'] if 'ADR-013' in m.get('message', '')})
    missed = [l for l in FORBID if l not in lines]
    false_pos = [l for l in ALLOW if l in lines]
    res.append(f'{name} exit={p.returncode} flagged={lines} forbidden_missed={missed} allowed_flagged={false_pos}')
finally:
  open(cfg, 'w', encoding='utf-8').write(orig)
  os.remove(dst)
open(OUT, 'w').write('\n'.join(res) + '\n')
print('\n'.join(res))

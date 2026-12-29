#!/usr/bin/env python3
"""Selftest for the profile-config patchers and the hook installers (t_5303ac51).

Unit:        patch-config.py and patch-hook-entry.py on the fixture configs in
             fixtures/patch-config/ (copied to a temp dir, never edited in place).
Integration: install-signoff-gate.sh, install-secret-guard.sh and
             install-merge-guard.sh, dry run and --apply, on a temporary profiles
             root. `hermes` is replaced by a stub on PATH that answers
             `config get hooks` / `hooks list` from the profile's config.yaml, so
             the run never reads or writes a real profile.

Usage: python3 patch-config.selftest.py [--hooks-dir DIR] [--keep]
  --hooks-dir  directory holding the patchers/installers under test (default: the
               directory of this file; point it at a pre-fix copy for the RED run)
  --keep       keep the temp dir and print its path

Exit code: 0 = every check passed · 1 = at least one check failed.
"""
import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
FIXTURES = HERE / "fixtures" / "patch-config"

SIGNOFF_M = "^kanban_complete$"
SECRET_M = "^(kanban_comment|kanban_create|kanban_complete)$"
MERGE_M = "^(terminal|process_manage|execute_code|tool_call|mcp__.*merge.*)$"

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail and not ok else ""))


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def run(cmd, env=None):
    p = subprocess.run(cmd, capture_output=True, text=True, env=env)
    return p.returncode, p.stdout, p.stderr


def entries(cfg):
    data = yaml.safe_load(Path(cfg).read_text(encoding="utf-8")) or {}
    out = []
    for e in ((data.get("hooks") or {}).get("pre_tool_call") or []):
        out.append((e.get("matcher"), Path(str(e.get("command"))).name, e.get("timeout"), e.get("fail_closed")))
    return out


def without_ptc(cfg):
    data = yaml.safe_load(Path(cfg).read_text(encoding="utf-8")) or {}
    hooks = dict(data.get("hooks") or {})
    hooks.pop("pre_tool_call", None)
    data["hooks"] = hooks
    data.pop("hooks_auto_accept", None)
    return data


def lines_kept(before_text, after_text):
    """Every original line is still present, in order (comments included)."""
    it = iter(after_text.splitlines())
    return all(any(line == a for a in it) for line in before_text.splitlines())


def backups(cfg):
    return sorted(p.name for p in Path(cfg).parent.glob(Path(cfg).name + ".bak.*"))


def place(fixture, dest_dir):
    dest_dir.mkdir(parents=True, exist_ok=True)
    cfg = dest_dir / "config.yaml"
    cfg.write_text((FIXTURES / fixture).read_text(encoding="utf-8").replace("__PROFILE__", str(dest_dir)), encoding="utf-8")
    return cfg


SIGNOFF = (SIGNOFF_M, "qa-signoff-gate.sh", 30, True)
SECRET = (SECRET_M, "secret-guard.sh", 30, True)
MERGE = (MERGE_M, "merge-guard.sh", 15, True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--hooks-dir", default=str(HERE))
    ap.add_argument("--keep", action="store_true")
    a = ap.parse_args()
    hd = Path(a.hooks_dir).resolve()
    py = sys.executable
    pc = [py, str(hd / "patch-config.py")]
    phe = [py, str(hd / "patch-hook-entry.py")]
    tmp = Path(tempfile.mkdtemp(prefix="patch-config-selftest."))

    def secret_args(cfg, *extra):
        return pc + [str(cfg), str(cfg.parent / "agent-hooks" / "secret-guard.sh"),
                     "--hook-marker", "secret-guard.sh", "--matcher", SECRET_M, *extra]

    def signoff_args(cfg, *extra):
        return pc + [str(cfg), str(cfg.parent / "agent-hooks" / "qa-signoff-gate.sh"), *extra]

    def merge_args(cfg, *extra):
        return phe + [str(cfg), "--command", str(cfg.parent / "agent-hooks" / "merge-guard.sh"),
                      "--matcher", MERGE_M, "--marker", "merge-guard.sh", "--timeout", "15", *extra]

    print(f"hooks dir under test: {hd}")
    for f in ("patch-config.py", "patch-hook-entry.py", "install-secret-guard.sh", "install-merge-guard.sh", "install-signoff-gate.sh"):
        print(f"  sha256 {sha(hd / f)}  {f}")
    print()

    # ── Unit ────────────────────────────────────────────────────────────────
    for fx in ("signoff-mid-file.yaml", "signoff-appended.yaml"):
        cfg = place(fx, tmp / "unit" / fx.replace(".yaml", ""))
        orig = cfg.read_text(encoding="utf-8")
        orig_rest = without_ptc(cfg)
        rc, out, err = run(secret_args(cfg, "--auto-accept"))
        check(f"U1[{fx}] secret-guard added next to the sign-off hook (rc 0, 'patched')",
              rc == 0 and "patch-config: patched" in out and entries(cfg) == [SIGNOFF, SECRET],
              f"rc={rc} out={out.strip()!r} err={err.strip()!r} entries={entries(cfg)}")
        check(f"U1[{fx}] every original line kept, other keys unchanged, one backup",
              lines_kept(orig, cfg.read_text(encoding="utf-8")) and without_ptc(cfg) == orig_rest and len(backups(cfg)) == 1,
              f"backups={backups(cfg)}")
        rc, out, err = run(merge_args(cfg))
        check(f"U2[{fx}] merge-guard appended → 3 entries in order",
              rc == 0 and entries(cfg) == [SIGNOFF, SECRET, MERGE], f"rc={rc} err={err.strip()!r} entries={entries(cfg)}")
        orig_sha = hashlib.sha256(orig.encode("utf-8")).hexdigest()
        check(f"U2[{fx}] two patches → two distinct backups, one of them is the original config",
              len(backups(cfg)) == 2 and orig_sha in {sha(cfg.parent / b) for b in backups(cfg)},
              f"backups={backups(cfg)}")
        h, nb = sha(cfg), len(backups(cfg))
        r1 = run(secret_args(cfg, "--auto-accept"))
        r2 = run(merge_args(cfg))
        r3 = run(signoff_args(cfg, "--auto-accept"))
        check(f"U3[{fx}] second run of all three patchers: rc 0, 'already present', file byte-identical, no new backup",
              all(r[0] == 0 and "already present" in r[1] for r in (r1, r2, r3)) and sha(cfg) == h and len(backups(cfg)) == nb,
              f"rcs={[r[0] for r in (r1, r2, r3)]} outs={[r[1].strip() for r in (r1, r2, r3)]}")

    cfg = place("no-hooks.yaml", tmp / "unit" / "no-hooks")
    orig = cfg.read_text(encoding="utf-8")
    rc, out, err = run(signoff_args(cfg, "--auto-accept"))
    data = yaml.safe_load(cfg.read_text(encoding="utf-8"))
    check("U5 back-compat: no flags → sign-off entry ^kanban_complete$, timeout 30, fail_closed, hooks_auto_accept",
          rc == 0 and entries(cfg) == [SIGNOFF] and data.get("hooks_auto_accept") is True and lines_kept(orig, cfg.read_text(encoding="utf-8")),
          f"rc={rc} out={out.strip()!r} err={err.strip()!r} entries={entries(cfg)}")
    check("U6 a comment naming the hook script does not count as an installed hook", entries(cfg) == [SIGNOFF])
    rc, out, err = run(secret_args(cfg, "--auto-accept"))
    h = sha(cfg)
    r1, r2 = run(signoff_args(cfg, "--auto-accept")), run(secret_args(cfg, "--auto-accept"))
    check("U5 secret-guard then appended; re-runs change nothing",
          rc == 0 and entries(cfg) == [SIGNOFF, SECRET] and r1[0] == r2[0] == 0 and sha(cfg) == h,
          f"rc={rc} err={err.strip()!r} entries={entries(cfg)}")

    cfg = place("other-hook-event.yaml", tmp / "unit" / "other-hook-event")
    rc, out, err = run(secret_args(cfg))
    data = yaml.safe_load(cfg.read_text(encoding="utf-8"))
    check("U7 `hooks:` with another event only: pre_tool_call added, post_tool_call kept",
          rc == 0 and entries(cfg) == [SECRET] and len((data.get("hooks") or {}).get("post_tool_call") or []) == 1,
          f"rc={rc} err={err.strip()!r} data={data}")

    cfg = place("inline-hooks.yaml", tmp / "unit" / "inline-hooks")
    h = sha(cfg)
    rc, out, err = run(secret_args(cfg))
    check("U8 inline `hooks: {...}`: refused (rc≠0), file untouched, no backup, no 'patched'",
          rc != 0 and sha(cfg) == h and not backups(cfg) and "patched" not in out, f"rc={rc} out={out.strip()!r}")

    cfg = place("no-hooks.yaml", tmp / "unit" / "empty-inline")
    cfg.write_text(cfg.read_text(encoding="utf-8") + "hooks: {}\n", encoding="utf-8")
    rc, out, err = run(signoff_args(cfg))
    rc2, out2, err2 = run(secret_args(cfg))
    check("U8b empty inline `hooks: {}` (accepted by the pre-fix patcher): sign-off then secret-guard → 2 entries",
          rc == rc2 == 0 and entries(cfg) == [SIGNOFF, SECRET], f"rc={rc},{rc2} err={err.strip()!r} {err2.strip()!r} entries={entries(cfg)}")

    cfg = place("signoff-mid-file.yaml", tmp / "unit" / "dry-run")
    h = sha(cfg)
    rc, out, err = run(secret_args(cfg, "--auto-accept", "--dry-run"))
    check("U9 --dry-run: rc 0, 'DRY RUN' naming the secret-guard entry, file untouched, no backup",
          rc == 0 and "DRY RUN" in out and "secret-guard.sh" in out and sha(cfg) == h and not backups(cfg),
          f"rc={rc} out={out.strip()!r} err={err.strip()!r}")
    rc, out, err = run(pc + [str(cfg), str(cfg.parent / "agent-hooks/secret-guard.sh"), "--hook-marker=secret-guard.sh", f"--matcher={SECRET_M}", "--dry-run"])
    check("U10 --opt=value form accepted", rc == 0 and "DRY RUN" in out and SECRET_M in out, f"rc={rc} out={out.strip()!r} err={err.strip()!r}")
    rc, out, err = run(pc + [str(cfg), str(cfg.parent / "agent-hooks/secret-guard.sh"), "--hook-marker", "other.sh"])
    check("U11 marker that is not part of the command refused (exit 3, file untouched)",
          rc == 3 and sha(cfg) == h, f"rc={rc} err={err.strip()!r}")
    rc, out, err = run(pc + [str(cfg), str(cfg.parent / "agent-hooks/secret-guard.sh"), "--no-such-flag"])
    check("U12 unknown option refused (exit 3, file untouched)", rc == 3 and sha(cfg) == h, f"rc={rc} err={err.strip()!r}")

    # ── Integration ─────────────────────────────────────────────────────────
    root = tmp / "profiles"
    stub = tmp / "stub-bin"
    stub.mkdir()
    (stub / "hermes").write_text(
        "#!/usr/bin/env bash\n"
        "# test stub: answers from $HERMES_HOME/config.yaml only\n"
        'cfg="${HERMES_HOME:?}/config.yaml"\n'
        'case "$1 $2" in\n'
        '  "config get") cat "${cfg}"\n'
        '    # STUB_LATE_WRITE: write again after a delay, like hermes\' late stdout flush;\n'
        '    # a reader that already closed the pipe makes this exit non-zero (SIGPIPE)\n'
        '    if [ -n "${STUB_LATE_WRITE:-}" ]; then sleep 0.3; echo "# stub trailer"; fi ;;\n'
        "  \"hooks list\") grep -E '^[[:space:]]+command:' \"${cfg}\" | sed -E 's/^[[:space:]]+command:[[:space:]]*\"?([^\"]*)\"?/  \\1  ✓ allowed/' ;;\n"
        "  *) exit 0 ;;\n"
        "esac\n", encoding="utf-8")
    (stub / "hermes").chmod(0o755)
    env = dict(os.environ, PATH=f"{stub}:{os.environ['PATH']}", HERMES_PROFILES_ROOT=str(root), MERGE_GUARD_PYTHON=py)
    for k in [k for k in env if k.startswith("HERMES_KANBAN_")]:
        env.pop(k)

    def inst(name, profile, *extra, extra_env=None):
        return run(["bash", str(hd / f"install-{name}.sh"), "--profile", profile, "--profiles-root", str(root), *extra],
                   env=dict(env, **(extra_env or {})))

    def announced_patch(out, cfg):
        return any(l.strip().startswith(f"patched {cfg}") for l in out.splitlines())

    cfg = place("signoff-mid-file.yaml", root / "p1")
    h = sha(cfg)
    rc, out, err = inst("secret-guard", "p1")
    check("I1 secret-guard dry run on a profile with the sign-off hook: 'would patch', nothing written",
          rc == 0 and "would patch" in out and sha(cfg) == h and not (cfg.parent / "agent-hooks").exists(),
          f"rc={rc} out={out!r} err={err!r}")
    rc, out, err = inst("secret-guard", "p1", "--apply")
    check("I2 secret-guard --apply: entry really written, installer announces 'patched'",
          rc == 0 and entries(cfg) == [SIGNOFF, SECRET] and announced_patch(out, cfg) and (cfg.parent / "agent-hooks/secret-guard.sh").is_file(),
          f"rc={rc} entries={entries(cfg)} out={out!r} err={err!r}")
    rc, out, err = inst("merge-guard", "p1", "--apply")
    check("I3 merge-guard --apply after it: 3 entries",
          rc == 0 and entries(cfg) == [SIGNOFF, SECRET, MERGE], f"rc={rc} entries={entries(cfg)} out={out!r} err={err!r}")
    h = sha(cfg)
    r1 = inst("secret-guard", "p1", "--apply")
    r2 = inst("merge-guard", "p1", "--apply")
    r3 = inst("signoff-gate", "p1", "--apply")
    check("I4 second --apply of the three installers: rc 0, config byte-identical, none announces 'patched'",
          all(r[0] == 0 for r in (r1, r2, r3)) and sha(cfg) == h and not any(announced_patch(r[1], cfg) for r in (r1, r2, r3))
          and not any("patch-hook-entry: patched" in r[1] for r in (r1, r2, r3)),
          f"rcs={[r[0] for r in (r1, r2, r3)]} outs={[r[1] for r in (r1, r2, r3)]}")
    rc, out, err = inst("secret-guard", "p1")
    check("I5 dry run after install reports 'already', not 'would patch'",
          rc == 0 and "already" in out and "would patch" not in out, f"rc={rc} out={out!r}")

    cfg = place("signoff-mid-file.yaml", root / "p1b")
    rc, out, err = inst("merge-guard", "p1b", "--apply")
    rc2, out2, err2 = inst("secret-guard", "p1b", "--apply")
    check("I6 reverse order (merge-guard, then secret-guard): 3 entries, secret-guard announced 'patched'",
          rc == rc2 == 0 and entries(cfg) == [SIGNOFF, MERGE, SECRET] and announced_patch(out2, cfg),
          f"rcs={rc},{rc2} entries={entries(cfg)} out2={out2!r} err2={err2!r}")

    cfg = place("inline-hooks.yaml", root / "p2")
    h = sha(cfg)
    rc, out, err = inst("secret-guard", "p2", "--apply")
    check("I7 patcher refusal: installer exits non-zero, does NOT announce 'patched', config untouched",
          rc != 0 and not announced_patch(out, cfg) and sha(cfg) == h, f"rc={rc} out={out!r} err={err!r}")
    rc, out, err = inst("signoff-gate", "p2", "--apply")
    check("I7 same for install-signoff-gate.sh",
          rc != 0 and not announced_patch(out, cfg) and sha(cfg) == h, f"rc={rc} out={out!r} err={err!r}")

    cfg = place("no-hooks.yaml", root / "p3")
    rs = [inst("signoff-gate", "p3", "--apply"), inst("secret-guard", "p3", "--apply"), inst("merge-guard", "p3", "--apply")]
    check("I8 fresh profile: sign-off, secret-guard, merge-guard installers in turn → 3 entries, hooks_auto_accept true",
          all(r[0] == 0 for r in rs) and entries(cfg) == [SIGNOFF, SECRET, MERGE]
          and yaml.safe_load(cfg.read_text(encoding="utf-8")).get("hooks_auto_accept") is True
          and announced_patch(rs[0][1], cfg) and announced_patch(rs[1][1], cfg),
          f"rcs={[r[0] for r in rs]} entries={entries(cfg)} outs={[r[1] for r in rs]} errs={[r[2] for r in rs]}")
    h = sha(cfg)
    rs = [inst("signoff-gate", "p3", "--apply"), inst("secret-guard", "p3", "--apply"), inst("merge-guard", "p3", "--apply")]
    check("I8 second round changes nothing and announces nothing",
          all(r[0] == 0 for r in rs) and sha(cfg) == h and not any(announced_patch(r[1], cfg) for r in rs),
          f"rcs={[r[0] for r in rs]}")

    cfg = place("signoff-mid-file.yaml", root / "p4")
    late = {"STUB_LATE_WRITE": "1"}
    rs = [inst("secret-guard", "p4", "--apply", extra_env=late), inst("signoff-gate", "p4", "--apply", extra_env=late)]
    check("I9 post-check: hermes exiting non-zero after an early-closed pipe is not a false 'WARN' (both installers, rc 0)",
          all(r[0] == 0 and "verified: hermes config get hooks lists the hook" in r[1] and "WARN" not in r[1] for r in rs)
          and entries(cfg) == [SIGNOFF, SECRET],
          f"rcs={[r[0] for r in rs]} outs={[r[1] for r in rs]}")

    passed = sum(ok for _, ok in results)
    print(f"\n{passed}/{len(results)} checks passed")
    if a.keep:
        print(f"kept: {tmp}")
    else:
        shutil.rmtree(tmp, ignore_errors=True)
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())

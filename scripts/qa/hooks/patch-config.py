#!/usr/bin/env python3
"""Idempotent, comment-preserving editor for a Hermes profile config.yaml.

Adds ONE `hooks.pre_tool_call` entry (by default the QA sign-off gate entry,
QA-001h) without reformatting the file. Since t_5303ac51 the entry is APPENDED
to an existing `pre_tool_call` list — a profile that already carries the
sign-off hook gains the secret-guard entry next to it — and idempotence is
judged per marker, on the parsed entries' `command` (a comment that merely
names the script does not count). The insertion planner is the one of
patch-hook-entry.py (shared, so both installers edit configs the same way);
the result must parse as exactly the original plus the new entry (plus
`hooks_auto_accept: true` with --auto-accept) before anything is written.

Usage:
  patch-config.py <config.yaml> <hook-command-path>
                  [--hook-marker TEXT]   (default: qa-signoff-gate.sh)
                  [--matcher REGEX]      (default: ^kanban_complete$)
                  [--timeout N]          (default: 30)
                  [--auto-accept] [--dry-run]

The marker must be a substring of <hook-command-path>, otherwise a second run
could not recognise the entry it wrote.

Output contract (read by the installers): exactly one stdout line starting
  "patch-config: patched "       → the entry was written (and re-verified on disk)
  "patch-config: hook already present " → nothing written
  "patch-config: DRY RUN "        → --dry-run, nothing written
Exit codes: 0 = one of the above · 2 = validation failed (file untouched) ·
3 = usage error (file untouched).
"""
import argparse
import importlib.util
import re
import shutil
import sys
from pathlib import Path
from typing import NoReturn

DEFAULT_MARKER = "qa-signoff-gate.sh"
DEFAULT_MATCHER = "^kanban_complete$"
DEFAULT_TIMEOUT = 30


def die(msg: str, code: int = 2) -> NoReturn:
    print(f"patch-config: {msg}", file=sys.stderr)
    sys.exit(code)


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> NoReturn:  # usage errors exit 3, not argparse's 2
        self.print_usage(sys.stderr)
        die(message, code=3)


def _load_planner():
    path = Path(__file__).resolve().with_name("patch-hook-entry.py")
    if not path.is_file():
        die(f"missing {path} (shared insertion planner)", code=3)
    spec = importlib.util.spec_from_file_location("patch_hook_entry", path)
    if spec is None or spec.loader is None:
        die(f"cannot load {path}", code=3)
    mod = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True  # never leave a __pycache__/ next to the scripts
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    ap = _Parser(prog="patch-config.py")
    ap.add_argument("config")
    ap.add_argument("hook_command")
    ap.add_argument("--hook-marker", default=DEFAULT_MARKER)
    ap.add_argument("--matcher", default=DEFAULT_MATCHER)
    ap.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT)
    ap.add_argument("--auto-accept", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    if not a.hook_marker or a.hook_marker not in a.hook_command:
        die(f"--hook-marker {a.hook_marker!r} is not part of the hook command {a.hook_command!r}", code=3)
    if not a.matcher:
        die("--matcher must not be empty", code=3)
    try:
        re.compile(a.matcher)
    except re.error as exc:
        die(f"--matcher is not a valid regex ({exc})", code=3)

    try:
        import yaml  # type: ignore
    except Exception:
        die("python3 PyYAML is required to validate the patched config")

    cfg_path = Path(a.config)
    if not cfg_path.is_file():
        die(f"config not found: {cfg_path}")

    planner = _load_planner()
    original = cfg_path.read_text(encoding="utf-8")
    if a.hook_marker == DEFAULT_MARKER:
        header = "# QA-001h QA sign-off gate — see QA_SIGN_OFF_GATE.md"
    else:
        header = "# Hermes pre_tool_call hooks — added by scripts/qa/hooks/patch-config.py"
    try:
        text, _before, expected = planner.plan_entry(original, a.hook_command, a.matcher, a.hook_marker, a.timeout, header)
    except planner.PlanError as exc:
        die(f"{exc} — {cfg_path} left untouched")
    if text is None:
        print(f"patch-config: hook already present in {cfg_path} ({a.hook_marker}, no change)")
        return 0

    if a.auto_accept:
        if re.search(r"(?m)^hooks_auto_accept:", text):
            text = re.sub(r"(?m)^hooks_auto_accept:.*$", "hooks_auto_accept: true", text, count=1)
        else:
            text += "hooks_auto_accept: true\n"
        expected = dict(expected, hooks_auto_accept=True)

    # Validate before writing: exactly the original plus the new entry (+ auto-accept).
    try:
        parsed = yaml.safe_load(text)
    except Exception as exc:
        die(f"patched YAML does not parse ({exc}) — {cfg_path} left untouched")
    if parsed != expected:
        die(f"patched config is not exactly the original plus the new entry — {cfg_path} left untouched")

    entry_desc = f"matcher {a.matcher} → {a.hook_command} (timeout {a.timeout}, fail_closed: true)"
    if a.dry_run:
        print(f"patch-config: DRY RUN — would add pre_tool_call entry {entry_desc} to {cfg_path}")
        return 0

    backup = planner.backup_path(cfg_path)
    shutil.copy2(cfg_path, backup)
    cfg_path.write_text(text, encoding="utf-8")
    # Re-parse from disk to prove what landed.
    if yaml.safe_load(cfg_path.read_text(encoding="utf-8")) != expected:
        shutil.copy2(backup, cfg_path)
        die(f"post-write verification failed — restored {backup}")
    print(f"patch-config: patched {cfg_path} with pre_tool_call entry {entry_desc} (backup: {backup})")
    return 0


if __name__ == "__main__":
    sys.exit(main())

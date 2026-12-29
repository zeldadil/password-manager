#!/usr/bin/env bash
# t_c2e34c24 — AC1 root cause, on the REAL hermes CLI (read-only: `config get hooks` only
# reads config.yaml). Shows the two facts that make `hermes config get hooks | grep -q X`
# a false FAIL under `set -o pipefail`:
#   (1) hermes writes its stdout in more than one write() — the YAML body, then a "\n";
#   (2) when the reader has already closed the pipe, hermes exits 120 (BrokenPipeError).
# So if grep -q matches on the first chunk and exits before the second write, the pipeline
# status is 120 even though the hook is configured. The window is a few microseconds,
# which is why the installer failed only now and then (3 occurrences), on random profiles.
# Usage: bash root-cause.sh [profile]   (default backend) — output: root-cause.txt
set -uo pipefail
P="${1:-backend}"
pd="${HOME}/.hermes/profiles/${P}"
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${HERE}/root-cause.txt"
W="$(mktemp -d "${TMPDIR:-/tmp}/tc2-rc-XXXXXX")"
exec >"${OUT}" 2>&1
echo "# root-cause.sh — $(date -u +%FT%TZ) — profile ${P} — $(hermes --version 2>/dev/null | head -1)"
echo
echo "## (1) write() calls hermes makes on fd 1 for 'config get hooks' (strace, main process)"
HERMES_HOME="${pd}" strace -f -e trace=write -o "${W}/strace.txt" hermes config get hooks 2>/dev/null >"${W}/stdout.txt"
# Children (git/uname probes) write to their own capture pipes; keep the writes of the pid
# that produced the YAML.
main_pid="$(grep -F 'write(1, "pre_tool_call:' "${W}/strace.txt" | awk '{print $1}' | head -1)"
grep -E "^${main_pid} write\(1," "${W}/strace.txt" | sed -E 's/^[0-9]+ /pid write: /' | cut -c1-90
echo "stdout bytes: $(wc -c <"${W}/stdout.txt") · line with the hook: $(grep -n -F 'qa-signoff-gate.sh' "${W}/stdout.txt" | cut -d: -f1)"
echo
echo "## (2) exit status of hermes when the reader closed the pipe before it wrote"
HERMES_HOME="${pd}" hermes config get hooks 2>"${W}/err.txt" | true
echo "PIPESTATUS=${PIPESTATUS[*]}  (hermes · reader)"
echo "stderr tail: $(grep -m1 -o 'BrokenPipeError[^]]*\]' "${W}/err.txt")"
echo
echo "## (3) the old installer test vs the capture test, 10 runs each on this profile"
old_red=0; new_red=0
for i in 1 2 3 4 5 6 7 8 9 10; do
  if HERMES_HOME="${pd}" hermes config get hooks 2>/dev/null | grep -q "qa-signoff-gate.sh"; then o="present"; else o="ABSENT(${PIPESTATUS[0]})"; old_red=$((old_red+1)); fi
  out="$(HERMES_HOME="${pd}" hermes config get hooks 2>/dev/null)"; rc=$?
  if [ "${rc}" -ne 0 ]; then n="hermes-failed(${rc})"; new_red=$((new_red+1)); elif grep -qF "qa-signoff-gate.sh" <<<"${out}"; then n="present"; else n="ABSENT"; new_red=$((new_red+1)); fi
  echo "run ${i}: old pipe test -> ${o} · capture test -> ${n}"
done
echo "old pipe test false-negatives: ${old_red}/10 · capture test false-negatives: ${new_red}/10"
echo "(the race is timing-dependent: 0/10 here does not refute it — see stub-cases.txt for the deterministic replay)"
sed -i "s#${HOME}#~#g" "${OUT}"

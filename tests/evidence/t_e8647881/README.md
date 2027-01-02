# t_e8647881 — `.gitleaks.toml` flags age private keys (ADR-015 backup key)

Follow-up of t_148caf70 (qa finding: the repo config had no age rule, so CI
`secret-scan` would not stop a committed `AGE-SECRET-KEY-1…` backup key).

## Change

- `.gitleaks.toml`: new rule `age-secret-key`, regex
  `AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}` (upper-case bech32
  alphabet, no 1/B/I/O), keyword `age-secret-key-1`. Dedicated rule, not
  `[extend] useDefault = true` (architect decision on the card).
- `scripts/qa/gitleaks-config.selftest.mjs`: generates age identities at run
  time (32 random bytes, bech32 under the HRP `AGE-SECRET-KEY-`), scans them
  with the repo config (`gitleaks dir -c .gitleaks.toml --redact`) and checks:
  - P1–P3, positive controls: exactly 1 finding, rule `age-secret-key`, exit 1,
    redacted. The key sits in an `age-keygen`-shaped `id.txt`, pasted in a
    markdown note, or in a JSON value.
  - N1–N6, nearest non-keys: 0 findings. N1 is one char short (57). N2–N5 put
    B, I, O or 1 inside the 58. N6 is the public `age1…` recipient.
  - R: no slice of a generated key appears in gitleaks' stdout, stderr or report.
- `.github/workflows/ci.yml`, job `secret-scan`: new step that downloads
  gitleaks 8.24.3, the same pinned version as the scan, and runs the self-test.
  `secret-scan-full-history.yml` is not touched.

No key literal is committed anywhere. Every key lives in a temp dir during the
run and is deleted afterwards.

## Evidence

| File | What it shows |
| --- | --- |
| `real-age-control.txt` (script: `real-age-control.sh`) | A: `age-keygen -y` (age 1.1.1, ADR-015 backup image) accepts 20/20 generated identities and rejects a one-char flip, so the generator makes real age keys. B: qa's repro, a key written by the real `age-keygen`: repo config gives 1 × `age-secret-key`, exit 1; master config gives 0 findings. C: age rejects a lower-case identity, so an upper-case-only rule misses no usable key. |
| `mutants-8.24.3.txt`, `mutants-8.30.1.txt` (script: `mutants.sh`) | The unmodified config passes. All 7 config mutants are killed: rule removed, charset `[A-Z0-9]`, length `{50,58}`, length `{59}`, `0` dropped from the charset, wrong keyword, lower-case HRP. |
| `full-history/` (script: `full-history-scan.sh`) | All-refs history scan (the weekly workflow's scope) with master's config and with this branch's config, same `.gitleaksignore`. Both exit 0 with no findings. Raw counts with the baseline removed are identical per rule, and there are 0 `age-secret-key` findings anywhere in history. |

Notes:

- `M5-charset-drop-0` is killed by chance. Each generated key has roughly 16%
  odds of containing no `0`, so all three positive keys miss `0` about 0.4% of
  the time. It stays in the list because it is a plausible typo.
- The unit-test fixture in `apps/services/api/tests/ops-archive.unit.test.ts`
  is built at run time (`'Q'.repeat(58)`), so no literal matches. The example
  inside `/usr/bin/age-keygen` is in the image, not the repo. Both are out of
  scope, as the card says.

Reproduce (from the repo root):

```sh
GITLEAKS_BIN=/path/to/gitleaks-8.24.3 node scripts/qa/gitleaks-config.selftest.mjs
bash tests/evidence/t_e8647881/mutants.sh /path/to/gitleaks "$PWD/tests/evidence/t_e8647881/mutants-8.24.3.txt"
bash tests/evidence/t_e8647881/real-age-control.sh <backup-image> /path/to/gitleaks <master-.gitleaks.toml> "$PWD/tests/evidence/t_e8647881/real-age-control.txt"
bash tests/evidence/t_e8647881/full-history-scan.sh /path/to/gitleaks "$PWD/tests/evidence/t_e8647881/full-history"
```

# t_369122b2 — `scan:test-data` green on master and run by CI (SEC-001 AR-4)

Card: `t_369122b2` (security review `t_72879f5b`, severity low). Architect decision on the card: qa fixes the
findings (real test data or justified false positives) and adds the scan to CI.

## Result

| | master `9f7aaa4` (before) | this branch (after) |
|---|---|---|
| files scanned | 232 (PNG snapshots read as text) | 184 text + 48 binary skipped |
| findings | **21**, exit 1 | **0** (1 waived), exit 0 |
| run by CI | no job | required job `lint-typecheck`, scan + self-test |

Transcripts: `before-master-scanner-on-master.txt`, `after-new-scanner-on-branch.txt`, `selftest.txt`,
`selftest-ab.txt`, `binary-skipped-extensions.txt` (48 × png). Regenerate with `bash tests/evidence/t_369122b2/reproduce.sh`.
The card body counted 19 findings on `6765249`; the two extra ones came with PR #280 (`NEGATIVE_TEST_CHECKLIST.md`), as
noted on the card.

## The 21 findings, one by one

| # | File:line | Finding | Class | Resolution |
|---|---|---|---|---|
| 1–3 | `apps/services/api/tests/be001h.integration.test.ts:120-122` | domain `doc.info` | property access in code | scanner: bare host in JS/TS code is not data |
| 4 | `apps/services/api/tests/migration.test.ts:70` | domain `fk.to` | property access in code | same |
| 5–7 | `apps/services/api/tests/openapi.test.ts:43-45` | domain `doc.info` | property access in code | same |
| 8 | `tests/e2e/smoke.spec.ts:21` | domain `test.info` | method call in code | same |
| 9–10 | `tests/e2e/web/security-csp.spec.ts:180-181` | domain `test.info` | method call, once inside a template `${…}` | same (the lexer treats `${…}` as code) |
| 11 | `tests/e2e/web/README.md:233` | domain `regen-dispersion.sh` | name of a tracked file | scanner: tokens naming a tracked repo path are skipped |
| 12–13 | `tests/security/NEGATIVE_TEST_CHECKLIST.md:162,229` | long base64 blob | tracked path `apps/web/src/components/ResourceDetailModal.test.tsx` | same, plus a base64 run must contain a digit |
| 14 | `…/form-login-light-web-chromium-linux.png` | domain `S.Es` | PNG bytes | scanner: binary files (NUL byte in the first 8 KiB) are skipped |
| 15 | `…/modal-resource-detail-web-webkit-linux.png` | domain `Cm.Cn` | PNG bytes | same |
| 16–17 | `apps/services/api/tests/auth/security.test.ts:101,110` | inline credential assignment | fixed literal JWT secret | **test changed**: `test-secret-<randomBytes(12) hex>` per run (fixtures convention) |
| 18–19 | `apps/services/api/tests/auth/security.test.ts:363` | two dictionary passwords | redaction-test input | **test changed**: low-entropy synthetic values (`xxxxxxxx1234`-style), still 3 redactions asserted |
| 20 | `packages/crypto/tests/vault.test.ts:185` | inline credential assignment | fixed literal master password | **test changed**: `test-password-<randomBytes(12) hex>` per run |
| 21 | `apps/web/src/components/PasswordGeneratorPanel.test.tsx:158` | URL on the EFF site | license attribution link the component renders | **waived** in `scripts/qa/scan-test-data.exceptions.json` with a reason |

The changed tests pass: `security.test.ts` 28/28, `vault.test.ts` 15/15 (local, Node 22).

Line 363 had to stay clear of gitleaks too. The old values on that line are baselined in `.gitleaksignore` only by the
fingerprints of the commits that introduced them, so a commit that edits the line is scanned afresh. A first attempt
(`synthkey-…`, `synth-pw-…`, the
old `token=` value) made `gitleaks detect --log-opts=origin/master..HEAD` report 2 `generic-api-key` hits. The
low-entropy values report none. That first attempt was pushed on a branch that was then deleted, with no PR opened;
this branch starts again from `master`.

## What the scanner change does not weaken

Each relaxation has a case where the same text must still fail (`scripts/qa/scan-test-data.selftest.mjs`, 27 cases):

- a property-looking host inside a string, a comment or template text is still a finding (B3–B5, B7);
- URLs and e-mails are findings anywhere, and a URL now fails on *any* non-reserved TLD, not only the curated list (B2);
- a file-like host that is not tracked in the repo still fails (B8);
- a text file is scanned; only a NUL byte makes a file binary (B14);
- a backtick literal assigned to a credential name is now checked too; only a value built with `${…}` is exempt (B11);
- a regex literal with a quote can only add findings (B15);
- secret-shaped findings cannot be waived; an exception is scoped to one file, one kind, one value (C2, C4).

`selftest-ab.txt`: on the master scanner 13 of the 27 cases fail (the fixed false positives, the new URL and backtick
rules, the exceptions file). Seven mutants of the new scanner (code mask off, binary skip off, path masking off,
backtick exemption widened, every host in code exempted, base64 rule off, exception not scoped to its file) are each
killed by at least one case; the unmodified scanner passes 27/27.

Known limit, kept on purpose: JSX text children (`<p>some host</p>`) are code to the lexer, so a bare host written
there is not reported; a URL or an e-mail there still is.

## Open pull requests

PRs #281 and #283 touch test files. Merged onto this branch, the scanner stays at 0 findings for both.

## CI

`lint-typecheck` is a required status check on `master`. It now runs `node scripts/qa/scan-test-data.mjs` and the
self-test right after `setup-node`, before `pnpm install` (the scanner has no dependency). No branch-protection change
is needed. The negative control (a real domain added to a fixture makes the job fail) is draft PR #285, DO NOT MERGE:
one line in `tests/fixtures/resource.ts` with a URL on a non-reserved `.com` host.

`ci-lint-typecheck-extract.txt` holds the scan lines of both `lint-typecheck` job logs, with each full log's sha256
(regenerate with `ci-job-extract.sh`):

- PR #284 head `70ed9f5`, job `164675800095`: success, scan `0 finding(s)`, self-test `27/27`;
- PR #285 head `eca5b22`, job `164675907191`: failure at the scan step, `1 finding(s)` on `tests/fixtures/resource.ts`
  line 108, `Process completed with exit code 1`. It is the only red check of that PR: the 12 other checks (e2e
  included) are green.

The commit that adds this extract only touches `tests/evidence/t_369122b2/`.

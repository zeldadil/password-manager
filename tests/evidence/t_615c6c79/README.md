# t_615c6c79 — NEGATIVE_TEST_CHECKLIST.md revision 2 (QA)

Card: `t_615c6c79` (review finding of `t_72879f5b`, severity low). Architect decision on the card: qa updates the
checklist to ADR-008, signs it, and marks replaced cases N/A with their reference.

Base: `master` `19cf036c24d0b6d370e93c6a4ccc8c517f03c464` (node v22, the CI major).

## What changed

- `tests/security/NEGATIVE_TEST_CHECKLIST.md` — revision 2. Same 76 case IDs. New Status column (§2.2:
  `covered` / `partial` / `gap` / `planned` / `N/A`), real test files on `master` with the test title, surfaces and
  routes that exist (`/auth/prelogin`, `/auth/unlock`, `/auth/lock`, …), cases adapted to ADR-007 B / ADR-008 / ADR-010
  (CRY-08, AUTH-03, AUTH-12, AUTH-13, PERM-11, AUTH-09), replaced or out-of-V1 cases `N/A` with their reference
  (AUTH-04, LEAK-05, PERM-03/04/05/08/12), extension and backup cases `planned` with the card that builds them. QA
  signature in §12; the Architect line stays pending.
- `scripts/qa/validate-checklist.mjs` — checks 1–5 unchanged in intent; check 3 exempts `N/A` rows; check 4 masks
  backticked tokens that are existing repository paths before the base64 test (a long path has the base64 alphabet);
  new check 6 (one row per ID, six cells, valid status, card or reference required by the status) and check 7 (every
  path cited by a `covered`/`partial` row exists and is not a glob — the defect that let revision 1 cite files that
  never existed).
- Follow-up card created: `t_8e0e5a3b` (triage, architect) — tests missing for LEAK-04 and LEAK-08.

## Files

| File | What it shows |
|---|---|
| `01-validate-checklist.txt` | Validator on revision 2: PASS, exit 0, tally 41 covered / 8 partial / 3 gap / 17 planned / 7 N/A, 93 cited paths exist |
| `02-negative-controls.txt` | `negative-controls.sh`: 2 positive runs + 10 mutated copies (revision 1, missing file, glob, partial without card, N/A without reference, duplicate row, unknown status, non-N/A row without path, runtime-generated base64 blob, seven cells) — each fails on the expected check; 12/12 |
| `03-suites-crosscheck.txt` | `run-suites-json.sh` + `crosscheck.mjs`: crypto 150/150, API 1297/1297, web 1036/1036, web integration 38/38 passed on `19cf036`; all 83 vitest file references of covered/partial rows ran and passed; 64 quoted titles matched automatically, 16 paraphrased titles listed (checked by hand against the test source) |
| `04-docs-lint.txt` | markdownlint-cli2 0.14.0 (0 errors), offline link check (PASS), policy hygiene (PASS) — the three `docs-lint` CI steps |
| `05-rev1-validator-on-rev2-doc.txt` | The revision 1 validator on the new document fails on the N/A rows and on a long path read as base64 — why checks 3 and 4 changed |
| `e2e-master-19cf036-excerpt.txt` | ASCII excerpt of the `e2e` job of CI run 53160001332 (push of `19cf036`, conclusion success): the five E2E specs cited by covered rows, 57/57 per engine. Full log sha256 `2c610272f4471a845b2b22c045e355f02c23f0f2c24bb8157ecfbf6d42cc5765` (not attached) |
| `negative-controls.sh`, `run-suites-json.sh`, `crosscheck.mjs`, `regen-transcripts.sh` | Reproduction scripts |

## Reproduce

```text
bash tests/evidence/t_615c6c79/run-suites-json.sh <scratch dir>
bash tests/evidence/t_615c6c79/regen-transcripts.sh <scratch dir>
```

## Not done here

- E2E specs were not re-run locally; their status rests on the `e2e` job of CI run 53160001332 on `19cf036`.
- `partial`/`gap` rows are tracked by their cards, not fixed here (qa tests and gates; it does not patch product code).
- Architect sign-off of §12 is pending.
- `pnpm scan:test-data` (red on `master` with 19 findings, not run by CI — `t_369122b2`) reports 2 more on this
  document (21): the long path `apps/web/src/components/ResourceDetailModal.test.tsx` read as a base64 blob on the
  LEAK-07 and WEB-04 rows. Same false-positive class as the 19, to be fixed by `t_369122b2`; the path is kept because
  the row must cite the real file.

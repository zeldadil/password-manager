# t_3867a774 — CSV parsing module for the Firefox / Chrome import (ADR-014)

Implements ADR-014 r2 §1, §2 and the §4 key computation, as aligned by architect's comment on the card
(that comment wins over the card body: the mapping is `{name, uri, username, password, notes}`, **not**
`description`). Parsing only: no UI, no network, no storage. The import screen is `t_810a63ad`.

## Change

- `apps/web/src/import/browserCsv.ts` (new, no dependency — ADR-013 §2.1, `package.json` unchanged):
  - `readCsvRecords(text, onRecord)` — RFC 4180 reader: comma separator; CRLF, LF or a lone CR ends a
    record; quoted fields keep commas, line breaks (verbatim, CRLF included) and `""` → `"`. It calls
    back record by record, so the row limit stops it early. **File errors** (`ImportFileError`): a
    quoted field never closed (`unterminated-quote`, with the line it opens on — never merged with
    the rest of the file), a quote inside an unquoted field or text right after a closing quote
    (`misplaced-quote`, with the line).
  - `parseBrowserCsvText(text)` — drops one UTF-8 BOM, detects the format from the header
    (case-sensitive, any order, extra columns ignored): Firefox = `url`, `username`, `password`,
    `httpRealm`, `formActionOrigin`; Chrome = `name`, `url`, `username`, `password` and no
    `httpRealm`. Anything else → `unknown-format`, whose message names both headers. Returns
    `{format, rows, invalid, dataRowCount}`.
  - `parseBrowserCsvBytes(bytes)` — 5 MiB check, then `TextDecoder('utf-8', {fatal: true})`; invalid
    UTF-8 → `invalid-utf8` (whole file refused).
  - `parseBrowserCsvFile(file)` — checks `file.size` against 5 MiB **before** reading a byte, then
    `file.arrayBuffer()`.
  - `duplicateKey({name, uri, username})` — ADR-014 §4 key, exported so the screen can key the
    existing vault resources the same way (`null` uri/username = empty).
  - `IMPORT_LIMITS` (frozen): 5 MiB, 5,000 data rows, name 255 (cut), username 255, uri 2,048,
    password 4,096, note 10,000.
- `apps/web/src/import/browserCsvFixtures.ts` (new, **test-only**) — synthetic export builders
  (`chromeExportCsv`, `firefoxExportCsv`, `csvField`, `syntheticImportSecret`) with each browser's
  header and quoting. Code only, no `.csv` dump (TEST_STRATEGY §7), and no data of its own: the
  scanned test file picks the `.test` URLs/names; every password/note a test does not set is
  `test-secret-<random hex>` per run (Web Crypto, so the builders also run in a Playwright page for
  `t_810a63ad` / `t_9bf1a659`). It sits in `src/`, not `tests/fixtures/`, because `tsc -b` checks the
  test files of `src/` and the web Docker build copies `apps/web` only (the first push imported
  `tests/fixtures/` and failed `docker-images` on CI). A unit test fails if any non-test file in
  `src/` imports it (mutant G1).
- `apps/web/src/import/browserCsv.test.ts` (new) — 84 unit tests.

## Row semantics (as implemented)

| Rule | Behaviour |
|---|---|
| Row number | 1-based data row: the first entry after the header is row 1. Blank lines are skipped, get no number and do not count toward the limit. |
| Row limit | Counted while parsing; the 5,001st data row throws `too-many-rows` at once (a syntax error further down is never reached — tested). Invalid rows count. 5,000 rows with multi-line notes are accepted (rows, not lines). |
| Invalid row | empty `password` (a whitespace-only password is kept); username > 255; uri (trimmed) > 2,048; password > 4,096; Chrome note > 10,000. Every reason is listed: `row 17: password empty; username longer than 255 characters`. |
| Name > 255 | Cut (never splitting a surrogate pair), `nameTruncated: true`, row stays valid (architect ruling). |
| Name fallback | Chrome `name` trimmed; if blank, and always for Firefox: host of `url` without a leading `www.`; no host → raw trimmed `url`; empty → trimmed username; empty → `Imported login <row number>`. |
| Values | `name`, `uri` trimmed; `username`, `password`, `notes` verbatim; `=`, `+`, `-`, `@` kept as text (no neutralisation). |
| Notes | Chrome `note` → `notes` (to be sealed in the secret by the screen, ADR-014 §3); Firefox never reads a `note` column. No `description` field exists on a row. |
| Duplicate key | `JSON.stringify([origin or raw uri, username.toLowerCase()(, name if uri and username are both empty)])`, computed on the stored values (trimmed uri, cut name). `new URL(uri).origin` lower-cases scheme/host and drops the default port; an opaque origin (`android://…`, `file:`) or a non-URL uses the raw string. |

### Choices this module made inside ADR-014 (flagged for review)

1. **"Has a host"** = the URL parses and its scheme is a WHATWG special scheme with a real host (`http`,
   `https`, `ftp`, `ws`, `wss`). This matches the ADR example (`android://…` has "no host": its host
   is opaque) without an http-only rule.
2. **A row whose column count differs from the header is invalid** (`column-count`, "row N: expected 5
   columns, found 2"). ADR-014 lists empty password and over-limit fields; a short/long row is added
   because its values may have shifted, e.g. a password into the `username` column that the preview
   displays (§5.3).
3. **A column the import reads, named twice in the header, refuses the file** (`duplicate-column`);
   repeated columns it does not read are ignored (they are "extra columns"). The message echoes only
   our own column name constant.
4. A **misplaced quote** (quote inside an unquoted field, or text after a closing quote) refuses the
   whole file, like an unterminated one: RFC 4180 does not allow it and guessing could shift values.

## Security properties and the tests that pin them

- No message ever contains file content: invalid-row messages match `^row \d+: [a-zA-Z ,;0-9]+$`, and
  `JSON.stringify(result.invalid)` holds no password, note, username or row (markers + the
  `test-secret-` prefix); CSV syntax errors hold not even an 8-char fragment of the secret.
- No `console`, storage, network or global state in the module (pure functions; review the file).
- Hostile inputs: a 4.9 MiB quoted password full of `,` and `""` → one invalid row, parsed < 5 s
  (72 ms in a local run); a 4 MiB unquoted line; formulas kept verbatim; invalid UTF-8 (middle and truncated
  tail) refused.

## Verification (local, this branch, rebased on `1d5c667`)

| Lane | Result |
|---|---|
| `apps/web`: `pnpm typecheck` | pass |
| `apps/web`: `pnpm lint` (eslint + prettier) | pass |
| `apps/web`: `pnpm test` | 78 files, 1204 tests pass (on the first push's tree, one run had 1 failure in the untouched `VaultPage.tagFilter.test.tsx` under load — it then passed 3/3 alone and in a full re-run) |
| `apps/web`: `pnpm test:integration`, `pnpm test:a11y` | pass |
| root `pnpm run test:integration:web` | pass |
| `scan-test-data.mjs` + self-test | pass, 0 findings |
| `gitleaks git --log-opts=origin/master..HEAD --config .gitleaks.toml` (8.30.1) | no leaks |
| `docker build -f deploy/web/Dockerfile --target build .` (runs `tsc -b && vite build`) | pass |
| Playwright | not run: this card has no UI and no route; E2E belongs to `t_810a63ad` |

### CI findings on the first push (PR #290, closed) and how they were fixed

- `docker-images`: the web image build type-checks `src/**/*.test.ts`, and the test imported
  `tests/fixtures/browserCsv.ts`, which is not copied into the image → the builders moved to
  `apps/web/src/import/browserCsvFixtures.ts` (test-only, guarded by a unit test).
- `secret-scan` (gitleaks `generic-api-key`, 6 hits): a local variable named after the keyword
  "secret", assigned from the fixture helper call, matched the keyword + identifier pattern. No real
  secret: the variable was renamed `sample`. As the
  hits were in the first commit's history and force-push is not available, the branch was
  re-committed as one clean commit on a new branch / new PR instead of adding baseline entries.

## Mutation testing

`node tests/evidence/t_3867a774/mutate.cjs` applies 69 mutants to `browserCsv.ts` (limits, decoding,
RFC 4180 reader, detection, mapping, validation and message leaks, name rules, duplicate key, and an
application import of the test-only fixtures) and runs `browserCsv.test.ts` for each. Result:
**69/69 KILLED**, 0 survived, 0 invalid probes — see `mutation-results.txt` (each mutant with the
tests that failed). Gaps found by earlier runs and closed with new tests: the unterminated-quote line
after an escaped quote on a later line (R10), and a syntax-error message leaking a secret fragment
(V8/V9).

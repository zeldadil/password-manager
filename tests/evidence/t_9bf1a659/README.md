# t_9bf1a659 — QA security verification of the browser CSV import (ADR-014)

Target: PR #297 (`t_810a63ad`, import screen), head `1c5fbb3e37030a80c5ea2099bad00cb2a9c5d3dd`, merged locally onto
`origin/master` `7119291de465e9b1a65c049d014b9426d736198a` (local merge commit `a2583b1`). Node 22 (CI major),
Playwright 1.63.0, engines `web-chromium` and `web-firefox`. WebKit cannot launch on this host: not run here (CI ran
`import.spec.ts` on WebKit for this head, `e2e` job green).

Everything here is a throw-away probe. Nothing in it runs in CI. To reproduce, copy `qa-import-security.probe.spec.ts`
to `tests/e2e/web/qa-import-security.spec.ts` in a checkout of the target, then run `run-probe.sh <out> "<grep>"
<project…>`. The scripts expect `repo/` next to them. They use private ports 3391/3392/4391.

## Verdict per acceptance criterion

| AC | Result | Where |
|---|---|---|
| 1. Network capture during an import: only ADR-010 ciphertext plus the non-secret metadata of ADR-014 leave the browser, never a password in clear | **pass** | Q1 |
| 2. After the import: nothing in clear in localStorage, sessionStorage, IndexedDB or the console; CSP unchanged; a hostile file (10,000 rows, formula injection, broken encoding) is refused or handled without a crash | **pass** | Q1, Q2, `static.txt` S1 |
| 3. 1,000-entry import: duration measured and recorded; no obvious memory leak | **pass** (with the finding below) | Q1 |

The review points from architect's hand-off (comment on `t_9bf1a659`) are also covered. No plaintext is sent or
logged (Q1, mutants M1/M6/M7/M11). The create helper seals with AAD = id (Q1: the blob under another id is refused,
3/3). At most 4 requests are in flight (Q3, M3). A retry keeps the id, and a 409 is resolved by a GET (Q3, M4/M9).
The report holds no password and no note (Q1 report DOM, Q3 report text). Hostile files are covered: 5 MiB, encoding,
malformed CSV, 5,000 rows (Q2). The 5 choices of comment 1818 are seen through the screen (Q2 `1818-*`). An imported
note survives a password change (Q5, ADR-014 §3). An imported `javascript:` / `data:` URI is never clickable (Q2,
ADR-014 §5.8).

## Probe cases (`qa-import-security.probe.spec.ts`, final revision sha256 `473c2625…1c87`)

Final runs: `transcripts/final3-probe-chromium.txt`, `transcripts/final3-probe-firefox.txt`. Result: 5/5 passed on
each engine.

- **Q1: 1,000-entry Chrome export, with 100 notes.** Every password and note carries a random per-run marker, and no
  other field does.
  - All 1,011 requests of the run: 1 origin, **0 carry the marker** in URL, headers or body. The 1,000
    `POST /api/v1/resources` bodies have exactly the keys `description, folderId, id, name, secretCiphertext, secretIv,
    secretTag, tagIds, type, uri, username`, with `description: null`.
  - Each of the 1,000 secret triples taken from the wire decrypts under the account key to `{v:1,password[,notes]}`.
  - Storage: local, session, IndexedDB (every store, every record), Cache Storage and cookies are all empty. 0 console
    lines, 0 page errors.
  - The document CSP equals `apps/web/csp.ts`, with 0 `securitypolicyviolation`.
- **Q2: hostile files.**
  - 10,000 rows and 5,001 rows: refused (row limit). 5 MiB + 1: refused (size).
  - Invalid UTF-8, UTF-16 with BOM, 64 KiB of random bytes: refused (not UTF-8).
  - Unterminated quote, misplaced quote, unknown header, empty file: refused, each with a message that echoes no value.
  - 4 MiB single line of commas: one invalid row, in 1.0 s. A 3 MB quoted CR/LF storm: one invalid row (note over the
    limit).
  - Formula strings (`=HYPERLINK(…)`, `@SUM…`, `+…`, `-…`, a DDE note) and markup (`<img onerror>`, `<script>`,
    `javascript:` and `data:` URIs) are stored **verbatim** (metadata read back, secret decrypted). They are shown as
    text: 0 links, 0 injected nodes, the XSS flag stays 0 in the vault list and in the entry screen.
  - Timings are in the transcripts. The preview of 5,000 rows takes 3.3 s in Chromium and 8.6–10.2 s in Firefox (the
    table is not virtualised, known limit #2).
- **Q3: ambiguous outcome.** On 24 entries, the server commits two creates, but the client sees a 503 for one and a
  dropped connection for the other. The report shows `server answered 503` and `no answer from the server`, and the
  server already holds 24. Retry re-sends the **same ids**: `409` then `GET /resources/<id>`, and the count stays 24
  (no duplicate). Peak in flight = **4** under a 250 ms server delay.
- **Q4: Lock during the import** (60 entries, 400 ms server delay). No create is issued after the app leaves the
  screen, in 12/12 runs timed on the page (fetch wrapper). The notice after unlock always equals the server count.
  Nothing is in storage. See "Observations" for the lock window.
- **Q5:** an imported note survives a password change made in the edit form: `{v:1,password:new,notes}`.

### Duration of a 1,000-entry import (AC 3)

The time is measured from the Import click to the report heading, on unmodified code, on this shared host.

| Engine | Runs (s) | Per entry |
|---|---|---|
| Chromium | 33.5, 19.3, 25.1, 36.4 | 19–36 ms |
| Firefox | 35.7, 32.9 | 33–36 ms |

Parse, vault check and preview take 0.3–0.7 s in Chromium and 0.4–1.5 s in Firefox. ADR-014 §6 expected "minutes at
most" for 5,000. Extrapolating linearly gives ≈ 1.5–3 min.

### Memory (AC 3)

This part covers Chromium only: CDP, forced GC twice before each reading.

JS heap used: 4.2 MB before the file, 5.2 MB on the report after 1,000 entries, and 18.0 MB on the vault listing 1,000
entries. There is no evident leak.

## Finding (non-blocking): the decoded file stays in memory while the report is shown

This finding is followed up in `t_2914ae3d` (frontend, triage).

Heap snapshot searched for the run marker, after a forced GC:

- preview: present (positive control);
- report: **present**;
- after leaving `/import`: absent.

V8 caps a string's name in a heap snapshot at 1,024 characters. The 10 hits (`pw0…pw8, note0`) are therefore the
first kilobyte of **one** string: the whole decoded CSV. `retainers.mjs` gives the chain
(`transcripts/retainers-report.txt`): the `onClick` closure of a report button → render context → `preview.rows[i].name`
→ *sliced string* → parent = the decoded file text, with every password and note in clear.

- Spike S1, `setPreview(null)` when the report is shown: still present (`spike-s1*.txt`).
- Spike S2, `previewRows` keeps flat copies of name, username and uri: **absent** on the report, still present on the
  preview (`spike-s2*.txt`).

ADR-014 §5.4 wants the rows dropped at the end ("the window of exposure is the import itself"). Here the window lasts
until the user leaves the report, which happens on navigation, lock, auto-lock or session end. The data never leaves
renderer memory, and that renderer holds the vault key anyway, so the finding is low severity and does not block #297.

## Observations (no new card)

- **Lock window.** `lock()` awaits `POST /auth/lock` before it navigates. During that round trip (19–283 ms measured)
  the import can still issue a create: 1 of 12 runs timed on the page (Firefox, +33 ms after the click, navigation at
  +283 ms); runs timed at route receipt saw 2 and 3 such creates in 2 of 13. In-flight creates that reach the server
  after the revocation get `401`. That 401 ends on `/login` instead of `/unlock` in 10 of the 25 Q4 runs with a
  navigation timestamp (`q4facts.sh`). This is pre-existing (known limit #1, `t_3a3448a9`), and the counts stay
  consistent.
- `final-q4-repeat5.txt` has one red run (chromium repeat 4). It timed creates at **route receipt**: a create reached
  the route 8 ms after the navigation. That run has no page-side timing, so when the page issued it is not known; route
  receipt lags the page's `fetch()`. The probe was then switched to page-side timing (`final-q4-repeat5-v2.txt`, 10/10
  green).

## Mutants (`mutants.sh`, `mutate.mjs`; probe revision `264e894e…`, N=20 for Q1)

`transcripts/mutants.txt`: **11/11 killed** by the PR's own unit files, and 10/10 by the probe. M2 cannot be seen end
to end, because notes never carry `v` or `password`. Each mutant died on its intended assertion
(`transcripts/mutants/`):

| Mutant | Unit | Probe | Probe assertion |
|---|---|---|---|
| M1 notes into `description` | 1 failed | Q1 failed | requests carrying the marker = 2 |
| M2 extra keys win over `v`/`password` | 1 failed | — | — |
| M3 concurrency 8 | 6 failed | Q3 failed | peak = 8 |
| M4 retry with new ids | 1 failed | Q3 failed | 26 resources, not 24 |
| M5 never stop | 3 failed | Q4 failed | 18 started after the lock |
| M6 `console.debug` of the password | 1 failed | Q1 failed | 20 console lines with the marker |
| M7 rows into sessionStorage | 1 failed | Q1 failed | persistence has the marker |
| M8 password in the preview | 3 failed | Q1 failed | preview DOM holds a password |
| M9 no 409 recovery | 5 failed | Q3 failed | retry never reaches 24 imported |
| M10 UTF-8 decoder not fatal | 2 failed | Q2 failed | no refusal for broken UTF-8 |
| M11 notes as a top-level body key | 2 failed | Q1 failed | marker on the wire |

Tree clean after the restore: `[]`.

## PR lanes re-run on the merged tree (`lanes.txt`, `static.txt`, `final-pr-import-spec.txt`)

- `apps/web`: typecheck 0, lint 0, `pnpm test` 82 files / 1,252 tests passed, `test:a11y` 90 passed.
- PR `import.spec.ts`: 6/6 passed on Chromium and Firefox.
- Static checks:
  - `apps/web/csp.ts`, `vite.config.ts`, `index.html` and `deploy/` are unchanged (0 diff lines; the `csp.ts` sha256 is
    identical).
  - The new and changed non-test sources hold no storage, console, telemetry, worker or new network call. The one hit
    is `refetch().catch` in VaultPage, a pattern false positive.
  - No `package.json` or lockfile change.
  - `gitleaks` git mode on the PR range: no leaks.

## Probe bugs during the run

- First Q2 run: it waited forever on an absent `<details>` (no action timeout); killed. It was fixed with a count check
  and `actionTimeout`.
- The first Q2 expectations assumed a 4 MiB comma line would be refused. It is handled as one invalid row instead,
  which is acceptable.
- The entry screen is a form, not a dialog: the URI is read from the input.
- Q4 v1 took the lock time Node-side, before `click()`: two false "starts after the lock" (`void-run2…`). v2 took it
  page-side but timed creates at route receipt (`void-run3…`, `final-q4-repeat5.txt`). v3 uses page-side timing for
  both.
- Void transcripts are kept as such and are not counted above.
- The first evidence PR (#302, commit `40babe4`) was closed unmerged. CI's truffleHog `URI` detector flagged a heap
  node label in `retainers-report.txt`: the window URL followed by `@<node id>` looks like `scheme://user:pass@host`.
  It was a false positive, but the commit stays in the branch history, which CI scans in full. `retainers.mjs` now
  writes ` #<id>` and masks `://`. The evidence was rebuilt on a fresh branch (`rebuild-v2.sh`). A local
  `trufflehog filesystem` run flags the old tree (control) and finds nothing in this one.

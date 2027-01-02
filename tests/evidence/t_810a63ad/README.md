# t_810a63ad — import screen (ADR-014): evidence

Card: `t_810a63ad` — FE: import screen (file, preview, confirmation, progress, report), ADR-010 encryption before
sending. Implements ADR-014 r2 §3 (helper change), §4 (preview, option, incomplete list), §5, §6, §7, as aligned by
architect's comment on the card (it prevails over the card body where they differ).

## What was built

| Piece | File | ADR-014 |
|---|---|---|
| `createResource(…, { secretExtra })`: extra keys sealed inside the secret as `{...extra, v: 1, password}`; a manual create passes nothing and seals exactly `{v: 1, password}` | `apps/web/src/api/resources.ts` | §3 |
| Plan: UUID v4 per row when the preview is built, duplicate status (vault / file), counts, allow-listed preview rows (name, username, uri, status) | `apps/web/src/import/importPlan.ts` | §4, §5.3, §6 |
| Bounded runner: ≤ 4 creates in flight, a failure is recorded with its HTTP status only (null = no answer) and the run goes on, `shouldContinue()` checked before every start | `apps/web/src/import/importRunner.ts` | §6, §5.5 |
| Screen `/import` (linked from Settings): file → vault read for duplicates → preview + destination folder + options → import (progress bar + polite live region, every 10 %) → report (imported count, failed rows + "Retry" with the same ids, skipped duplicates, invalid rows, notes stored encrypted, delete-the-CSV reminder) | `apps/web/src/pages/ImportPage.tsx` (+ `.css`) | §4–§7 |
| "Your last import stopped" notice on the vault (and the import screen) when the screen went away mid-run (lock, session end, navigation): counts only, memory only, shown to the account that ran it, dropped for another account | `apps/web/src/stores/importNoticeStore.ts`, `apps/web/src/components/ImportStoppedNotice.tsx` | §5.5 |

Security rules as implemented (ADR-014 §5):

- The parsed rows (with passwords/notes) live in refs of the screen only — never React state, never the query cache,
  never storage, never a log. The file input is reset as soon as the file is read. Rows are dropped at the end, on
  Cancel, on a vault-key change and on unmount; only the failed entries are kept for "Retry" until the user leaves the
  report.
- The existing-vault list read for the duplicate check (`listAllPages('/resources')`) is reduced to §4 keys at once and
  is not cached.
- Notes go in the encrypted secret as `notes`, never in `description` (`description: null` on the wire).
- uris are rendered as text, never links (`javascript:` / `data:` included).
- A run is tied to the screen and to the vault key it started with: leaving the screen (what a lock or a session end
  does: `RequireAuth` unmounts the shell) or "Stop" starts no further entry. Two guards on purpose (unmount cleanup
  sets `stopRef`; `shouldContinue` also reads `mountedRef` and the key).
- Duplicates skipped by default ("Import duplicates too" to include them; never an update). When `listAllPages`
  returns `complete: false`, the preview says so and the import stays disabled until "Import without checking for
  duplicates in my vault" is ticked; duplicates inside the file are still detected. The re-run text (report and
  notice) carries the "unless your vault holds more than 5,000 entries" caveat when the vault check was unavailable.

## Tests (run locally, 2027-01-02, on this branch)

| Lane | Result |
|---|---|
| `apps/web`: `pnpm typecheck` | green |
| `apps/web`: `pnpm lint` (eslint + prettier) | green (3 pre-existing warnings, none in changed files) |
| `apps/web`: `pnpm test` | 82 files, 1252 tests passed |
| `apps/web`: `pnpm test:integration` | 3 files, 50 tests passed |
| `apps/web`: `pnpm test:a11y` | 5 files, 90 tests passed (includes `ImportPage.a11y.test.tsx`, 6 states, `violations == []` and `incomplete == []`) |
| root: `pnpm run test:integration:web` | 10 files, 47 tests passed |
| root: `pnpm run scan:test-data` | PASS, 0 findings (1 pre-existing waiver) |
| gitleaks on the changed files | no finding in any file of this change |
| Playwright `web-chromium` + `web-firefox`: `import.spec.ts`, `a11y-axe.spec.ts` (now grades `/import`), `resource-form.spec.ts` (manual create unchanged), `shell-nav.spec.ts` | 22/22 passed (private ports 3370/3371/4370) |
| Playwright `web-webkit` | not run locally (WebKit cannot launch on this host: missing system libraries); CI runs it |
| Visual baselines (`import-file`, `import-preview`, `import-report` × 3 engines) | rendered by CI only: Visual baselines run 53288559430 on commit 654a24d (9 new PNGs, each reviewed by eye in the three engines; the other 50 byte-identical to master; `form-resource-edit-web-chromium` differed in that run only — identical in the previous run 53288216551 on this branch, Chromium raster noise, not committed) |

New tests:

- `src/api/resources.test.ts` (+4): manual create seals exactly `{v:1, password}` (no options, `{}`,
  `{secretExtra: undefined}`); extras sealed, never in the metadata; `v`/`password` win; extras re-sealed under the new
  id after a real 409 `/id` collision.
- `src/import/importPlan.test.ts` (9), `src/import/importRunner.test.ts` (6).
- `src/pages/ImportPage.test.tsx` (17): real route table + fetch stub + real vault key; every created secret is
  decrypted in the test. Covers the Settings link, Chrome and Firefox previews, a refused file, the wire body (exact
  key set, no plaintext, folder, `description: null`), the 4-in-flight limit and the live region, duplicates (default
  and "import too"), the incomplete vault gate, failure + retry with the same ids, Stop, leaving the screen and the
  header Lock mid-run (no create starts afterwards; the notice carries the counts), the notice's account binding,
  `javascript:` uris as text, nothing to import, Cancel. Console spies and storage checks on the main flow.
- `src/pages/ImportPage.a11y.test.tsx` (6 states).
- `tests/e2e/web/import.spec.ts` (3 tests, real API): Chrome flow end to end (entries read back through the API and
  decrypted on the test side, password + `notes`; every request URL/body, `localStorage`/`sessionStorage`/IndexedDB
  names/cookie and console checked for the plaintext; `javascript:` uri not a link in the vault); Firefox flow with a
  500 injected once (`page.route`) → reported → "Retry" re-sends the same id, peak in-flight ≤ 4 (and > 1); axe on
  the preview and the report.

## Mutation probes

`node tests/evidence/t_810a63ad/mutate.cjs` (a probe whose `from` text does not occur exactly once is INVALID, never
SURVIVED; `mutate.cjs <ID>…` runs a subset without rewriting the results file). Full results:
`mutation-results.txt` (written by the last full run): **34 mutants, 34 killed**, none invalid, none survived
(4 on the helper, 6 on the runner, 7 on the plan, 15 on the screen, 2 on the notice).

- S3 removes both stop guards of the screen at once; removing only one of them is an equivalent mutant (the other
  still stops the run), documented in the script.

## Known limits (not fixed here)

- **A lock started by the user while creates are in flight:** `POST /auth/lock` revokes the tokens while up to 4
  creates are still on the wire. If one of them gets a 401 before the shell unmounts, `useSessionRequest` calls
  `extend()`, whose refresh is refused, and `expire()` can send the user to `/login` instead of `/unlock`. This race
  exists for every screen with requests in flight during a lock; the import makes it more likely. No entry is lost
  or duplicated (ids are kept; a re-run skips what is there). Left to architect to decide whether it needs a card.
- The preview renders every valid row (up to 5,000) in a scrollable table; no virtualisation (see `t_87e6d6ca` for the
  vault table's rendering cost).
- The idle auto-lock of this app is the server refusing the refresh (`session-expiry.spec.ts`); it ends the session
  through `expire()`, which unmounts the screen exactly like the Lock button tested here. No separate spec drives the
  16-minute idle path during an import (requests keep the session active while an import runs).

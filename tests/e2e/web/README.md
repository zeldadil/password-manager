# E2E — Web critical paths (QA-002a)

Playwright suite for the Web UI's critical user paths, run against the real stack: the
API on a fresh SQLite file and the production build of `apps/web`. This directory is the
harness the other QA-002 cards build on (`t_6adb0178` is the base card).

## What runs

| Spec | Path | UI / API split |
|---|---|---|
| `vault.spec.ts` | register → unlock → vault list + search → view secret (Reveal) → lock → unlock → Reveal again | all UI; the three resources are seeded through the API |
| `folders.spec.ts` | folder create → move a resource in → permission mask applied; rename and delete a folder; the vault row shows the folder | through the UI since `t_37fc5ece`: folder created on the Folders screen (blank-name negative control), resource moved from its edit form, rename / delete (dismissed-confirm negative control) on the Folders screen. Accounts, the resource and the folder's permission mask stay on the API (the UI has no mask editor). Mask checked from the grantee's side (404 → 200 read, 403 update) |
| `tags.spec.ts` | tag create → assign → filter | create and assign in the UI (Tags screen), assignment checked through the API; **filter is a `test.fixme`**: no tag filter exists yet (UI or API) |
| `rate-limit.spec.ts` | 5 wrong master passwords → lockout → unlock after the cooldown | all UI; the server-side lockout is also checked through the API |
| `shell-nav.spec.ts` | the sidebar's primary nav lists Vault, Folders, Tags, Generator, Settings; each link opens its screen client-side (URL, `aria-current="page"`, `h1`, no document request, `window` marker kept); after unlock → Tags → Vault, Reveal still decrypts (the vault key survived) (`t_8654c4d8`) | all UI; one resource seeded through the API |
| `shell-responsive.spec.ts` | the shell at 360 px (`t_f64ea39f`): the page never scrolls sideways; the sidebar is collapsed (hidden, out of the a11y tree) behind the header's "Navigation menu" toggle; Enter opens it with focus on the first entry, Escape closes it back to the toggle; a nav link from it navigates client-side (`window` marker kept) and collapses it; the detail modal fits; axe (default rules + target-size) finds no violation and nothing incomplete, navigation closed, open, and in the modal | all UI; one resource seeded through the API |
| `session-expiry.spec.ts` | idle past the auto-lock timeout → next request ends the session → unlock restores the vault | all UI |
| `resource-form.spec.ts` | register → unlock → **create (form)** → search → **edit** (metadata only, then a new password) → lock → unlock → view secret; create with an empty password refused on the field, nothing sent; generator (embedded in the form) → create with the generated password | all UI; one resource seeded through the API (search exclusion); every stored secret is also read back through the API and decrypted on the test side (`seed.readResourceSecret`, ADR-010) |
| `security-tamper.spec.ts` | tampered ciphertext → Reveal / Copy fail with the one generic message; no technical trace, no crash (an intact resource still reveals in the same session), no key / plaintext / ciphertext in the console, DOM, title, URL, Web Storage or request URLs; premise: nothing is persisted in Web Storage or IndexedDB | 5 at-rest variants (stored blob overwritten through the API: bit flips in ciphertext / tag / IV, truncation) and 5 in-transit variants (`page.route`: AAD swap, bad base64, wrong IV size, empty, missing fields) |
| `security-xss.spec.ts` | injection strings in name, username, URI, description (notes), password, tag name, folder name and the search box → rendered literally, never parsed or executed (`__xssHit` binding, `on*` / `data-xss` / `javascript:` / inline-script DOM scan, no `src=x` request) | form entry (UI) and stored injection (API); vault list, detail modal + Reveal, edit form, Tags screen |
| `security-csp.spec.ts` | every app document is served with the SEC-001 web policy (`apps/web/csp.ts`, `preview.headers`, `t_8e08359a`) and no `<meta>` copy; the served app blocks and reports a deliberate violation; positive control under the SEC-001 reference policy; first key derivation (Argon2id WASM, `'wasm-unsafe-eval'`) and the nominal journey raise no violation under the served policy | served policy read from the document responses; only the positive control injects a header with `page.route` (what a proxy would add) |
| `a11y-axe.spec.ts` | axe-core in the real engine on every route of `apps/web/src/routes.tsx` (tied to it in both directions): 5 pre-auth cases incl. the 2 guards, the 9 shell screens, the detail modal (password revealed), the account disclosure; again in the light theme, and the pre-auth screens after Lock in the light theme. Per state: `violations == []` **and** `incomplete == []`, `color-contrast` and `target-size` each grade ≥ 1 node, every rule axe enables by default ran, and two deliberate mutations must fail (`color-contrast`, `target-size`) | all UI; data seeded through the API (QA-002d, `t_0c22d797`) |
| `visual.spec.ts` | screenshot comparison against **committed** baselines (`visual.spec.ts-snapshots/`, one PNG per screen and engine): login, register, unlock, vault (dark, light, and at 360 px with the navigation collapsed and open), resource detail modal, new / edit resource, change master password, generator, tags, import (file step, preview, report) | all UI; fixed synthetic display values, volatile parts masked (QA-002d, `t_0c22d797`) |
| `performance.spec.ts` | budgets that fail CI: vault of 100 resources listed < 2 s after the unlock response (every sample); search answered < 100 ms after the debounce fires (median of 5) and one request per typing burst; 2 controls that inject a delay above each budget and require the measurement to see it | all UI; 100 resources, 3 folders, 4 tags seeded through the API (QA-002e, `t_c02b7770`). See "Performance budgets" below |
| `performance-large.spec.ts` | the same operations on a vault of 1 000 resources, plus the tag filter: vault listed after the unlock response (every sample), search answered after the debounce fires (median of 7 + per-sample ceiling, one request per burst), sidebar tag click → tagged rows painted (median of 7 + ceiling); 1 control that delays the tag filter past its budget | all UI; 1 000 resources with ADR-010 encrypted secrets, 10 folders, 27 tags seeded once per file through the API (`t_a1ee8fa8`). See "Large vault (1 000 resources)" below |
| `argon2-unavailable.spec.ts` | Argon2id WASM unusable (`t_3e3fbc0f`) → register and unlock show one generic error well before the 30 s guard, the form is usable again, no `/auth/register` / `/auth/unlock` is sent, and an unlock retry sends nothing | two faults: WASM compile refused (SEC-001 policy as written, used only as a fault injector; no policy decision implied) and `.wasm` answered 404 (`page.route`) |
| `import.spec.ts` | bulk import (ADR-014, `t_810a63ad`): Chrome export → Settings → Import → preview (format, counts, duplicate, invalid row, no password on the page) → destination folder → import → report (notes stored encrypted, delete-the-CSV reminder); every entry read back through the API and decrypted on the test side (password + `notes`); no plaintext in any request, in storage or in the console; a `javascript:` uri is never a link. Firefox export with one create refused once (500) → reported → Retry with the same id; peak creates in flight ≤ 4. axe on the preview and the report | all UI; account, folder and the duplicate seeded through the API; the CSV is built in memory (`browserCsvFixtures.ts`) and handed to the file input as a buffer; the 500 is injected with `page.route` |
| `import-memory.spec.ts` | the import screen keeps no decoded CSV in memory once the import is over (ADR-014 §5.4, `t_2914ae3d`): per-run marker in every password/note, forced GC, CDP heap snapshot — found on the preview (positive control), absent on the report; with 2 creates refused (Chrome with notes, Firefox), only the failed entries' secrets are reachable, none after Retry. Chromium only (CDP `HeapProfiler`); negative controls in `tests/evidence/t_2914ae3d/` | all UI; account seeded through the API; failures injected with `page.route` |

The security specs (`t_ee1e9be0`) use `support/security.ts` (page observations, leak needles,
XSS DOM scan). Each of their assertions has a mutation that must turn it red, kept with the
evidence in `tests/evidence/t_ee1e9be0/` (patch generator and runner script there).
The resource model has no custom fields on master; the ADR-010 payload's extra keys (where they
would live) are seeded with payloads and are never rendered.

`resource-form.spec.ts` (`t_30981437`, after FE-003e) checks each secret the form stores twice: by
Reveal after a fresh unlock (browser-side decryption) and by `seed.readResourceSecret`, which
reads the record through the API and decrypts it under the session's own vault key, independent
of the browser. The generator journey uses the panel embedded in the form; the standalone
`/generator` screen has no path into the form (its "Fill form" is disabled by design, FE-003f),
which the spec also asserts.

### Known defects pinned with `test.fail()`

A test marked `test.fail()` asserts the **correct** behaviour and is expected to fail
while the defect is open. It is reported as passed ("expected to fail"); once the defect
is fixed it turns red, so the annotation must be removed in the fixing PR. Each one names
its follow-up card in the annotation.

| Test | Defect on master | Card |
|---|---|---|
| tags: the Tags screen shows a tag right after it is assigned | `TagsPage` reads resources from the vault's query cache; the inactive query is never refetched after the PATCH | `t_f14e9e6c` |
| session-expiry: the auto-lock warning banner appears in the last minute | `AutoLockBanner` re-evaluates visibility only when `expiresAt` changes (no timer) | `t_e74cfcda` |

A `test.fail()` test only proves the defect if it fails at its last assertion. Its earlier
steps (seed, sign in, navigate) are the same as in the passing tests, which catch any
breakage there.

The API-driven folder steps and the tag-filter `fixme` come from features missing on master
(folder UI, tag filter): scope gap card `t_f584f2cc`. The third gap of that card, shell
navigation, is closed (`t_8654c4d8`): every authenticated screen is reached through the
sidebar's primary nav (`ui.openFromNav`, `ui.openShellRoute`), so the specs fail if a link
is removed or if a click loads a new document.

## Stack (`playwright.config.ts` → `webServer`)

- **API**: `support/start-api.mjs` creates a temp directory with a fresh SQLite file,
  applies the migrations, draws a per-run random `JWT_SECRET`, and starts the API with
  `tsx` on `E2E_API_PORT` (default 3210). The temp directory is removed on exit.
- **Web**: `vite build`, then `vite preview` on `E2E_WEB_PORT` (default 4210). The preview
  server proxies `/auth/*` and `/api/v1/*` to the API (`apps/web/dev-proxy.ts`), so the
  browser sees one origin, as in production.
- Projects `web-chromium`, `web-firefox`, `web-webkit` run this directory; the engine
  projects (`chromium`, `firefox`, `webkit`) ignore it.
- `workers: 1`: the specs share one API process whose clock they move forward.

## Time control

Two flows depend on server-side windows of 15 minutes (account lockout, access-token
lifetime and auto-lock inactivity). Nothing sleeps:

- the browser clock is driven with `page.clock` (`install()`, `fastForward()`);
- the API clock is moved with the `serverClock` fixture, which calls the test-only shim
  `support/clock-shim.mjs` preloaded into the API process (`--import`). The shim shifts
  `Date.now()` / `new Date()` by a forward-only offset and listens on `E2E_CLOCK_PORT`
  (default 3211, bound to 127.0.0.1). It is inert unless `E2E_CLOCK_CONTROL_PORT` is set,
  which only `start-api.mjs` does.

The prelogin limiter allows 20 requests per minute per IP and every browser unlock spends
one. The auto fixture `freshPreloginWindow` moves the API clock past the current window
before each test, so tests never throttle each other.

## Data (AR-2 / AR-4, TEST_STRATEGY §7)

- Every account, folder, tag and resource is created **through the public API** right
  before the test that uses it (`support/api.ts`), never by a DB insert and never from a
  data file.
- Values come from `support/synthetic.ts`: run-unique random suffixes, reserved TLDs only
  (`.example.test`), master passwords and secrets from `tests/fixtures/crypto.ts`
  (`randomBytes`). Nothing is hard-coded, so no value can come from a real vault.
- Resources are encrypted on the test side with `@password-manager/crypto/client`
  (pm-v1 derivation + ADR-010 resource secrets), exactly as the Web UI does, so Reveal
  decrypts a real ADR-010 ciphertext.
- Under Node, argon2-browser is loaded through its `loadArgon2WasmModule` hook
  (`support/argon2-node.ts`), the same approach as the crypto unit tests.
- Exception, `visual.spec.ts` only: the names, usernames, URIs, folder and tag shown on
  screen are fixed synthetic values (`VISUAL_FIXTURE`, reserved `.example.test` TLD, no
  secret), because random text changes text widths and so the layout under comparison.
  The account and every password stay random and are never on screen. The spec asserts
  the vault list order the API now guarantees (name, case-insensitive, then id,
  `t_86bf8a0d`). Before that fix, rows came in the order of the random secret IVs.

## Accessibility in the browser (`a11y-axe.spec.ts`, QA-002d)

The jsdom sweep of FE-001k (`apps/web/src/a11y/routes.a11y.test.tsx`) disables
`color-contrast` (WCAG 1.4.3) and `target-size` (WCAG 2.5.8): jsdom has no rendering and
no geometry. This spec grades the production build in Chromium, Firefox and WebKit with
`@axe-core/playwright` (`support/axe.ts`):

- **Rule set**: axe's default set with nothing disabled, **plus `target-size`**, which
  axe-core 4.14 leaves out of its default run (measured: absent from every result
  bucket unless enabled). The harness reads axe's rule registry in the page and fails
  if a rule enabled by default did not run, so a `disableRules()` or `withRules()` added
  later turns the spec red rather than shrinking it quietly.
- **Verdict per route/state**: `violations == []`, `incomplete == []`, and
  `color-contrast` / `target-size` each in `passes` with at least one node.
- **Viewport**: grown until no scroll container clips content. In the fixed-height shell,
  text below the fold of `<main>` is otherwise reported `incomplete` for
  `color-contrast` ("partially obscured"), which was measured on the resource form at
  1280×720.
- **Stable state before measuring** (`t_e22bfa99`): the shell helpers return only once the
  route's own `h1` is the page's only `h1` (`SHELL_HEADINGS` in `support/fixtures.ts`) —
  the router changes the URL before React commits the new screen, so "a visible h1" can
  still be the previous one. `gradeRoute` then waits until nothing is loading
  (`aria-busy`, "Loading folders…"-style / "Saving…" text), nothing animates and the layout of
  `<main>` is unchanged for 10 frames (`waitForSettledPage`), re-fits the viewport until
  the content fits it, and fails (soft) if the screen or its height moved during the
  scan. CI run 52843149535 had fitted the viewport to the Vault page and graded the
  taller resource form clipped by `<main>`: four `incomplete` "partially obscured".
  Analysis, reproduction and the 20-run loops: `tests/evidence/t_e22bfa99/`.
- **Mutations, on every graded state**: the app's `--foreground` token is pushed close to
  the background (it must fail `color-contrast` on real elements styled by the real
  stylesheet), and two adjacent 12 px buttons are injected (they must fail `target-size`).
  Both run through the same builder as the verdict.
- **Evidence**: one `A11Y <engine> <theme> <route> -> <resolved> (<state>) violations=…
  incomplete=… passes=… color-contrast.nodes=… target-size.nodes=… mutation[…]=…` line per
  state in the run log, plus an `a11y-routes.json` attachment per test in the report.

A real violation is a frontend defect: report it, never silence the rule.

**Known violations (pinned).** A real violation that is reported and still open goes in
`KNOWN_VIOLATIONS` (`support/axe.ts`). An entry is scoped to one engine, theme, rule and
target, and names its card. The rule keeps running on every node and the pinned node is
still logged (`known=` in the `A11Y` line). The entry also **requires** the finding to be
present wherever its target exists, so the fix turns the spec red until the entry is removed,
like a `test.fail()` pin.

| Engine / theme | Rule | Target | Card |
|---|---|---|---|
| — | — | none pinned | — |

The two WebKit dark-theme `color-contrast` pins of `t_2a31a1f1` (`.app-header__theme-toggle`
and the generator's "Regenerate", both unstyled buttons drawn in WebKit's default colours) were
removed by its fix. The unit contract `apps/web/src/buttonStyles.contract.test.ts` now fails
on any `<button>` whose classes have no base rule setting `color` and a background.

## Visual regression (`visual.spec.ts`, QA-002d)

- Baselines live in `visual.spec.ts-snapshots/` (`<screen>-<project>-linux.png`) and are
  **committed**. `playwright.config.ts` sets `updateSnapshots: 'none'`: a missing or
  different screenshot fails the run, and nothing is written unless `--update-snapshots` is
  passed on purpose.
- Comparison: per-pixel threshold 0.05 (`VISUAL_THRESHOLD`; Playwright's default 0.2 let a
  5.1:1 → 2.5:1 change of the muted text token pass unnoticed, measured) and a 10-pixel
  budget (`VISUAL_MAX_DIFF_PIXELS`): Chromium differs by 1–2 isolated pixels between CI runs
  of the same commit, and the smallest real change the source mutations produced was 367 px.
  Volatile parts are masked: detail-modal
  timestamps, the tag id prefix, and the generator output and entropy. The viewport, locale
  and timezone are pinned. Firefox's `:visited` styling is switched off for this file
  (`layout.css.visited_links_enabled`): Firefox shares visited history across the contexts of
  one browser, so links visited by earlier specs changed colour in the full run (CI run
  52781759310, `form-login`). Firefox renders differ between the QA host and CI by a few
  hundred anti-aliased pixels at this threshold; Chromium renders matched. Judge visual
  results on CI only.

### Visual baselines: how to regenerate them

Baselines must be rendered in the CI environment: the Playwright container image pinned (tag
and digest) as `PLAYWRIGHT_IMAGE` in `.github/workflows/ci.yml` for the `e2e-engine` jobs and,
identically, in `visual-baselines.yml` (`t_4141f45e`). A PNG rendered elsewhere differs in font raster and
fails CI (the bare `ubuntu-latest` runner's fonts already move every glyph). Fonts come from
`tests/e2e/support/fontconfig/fonts.conf` (Liberation families, with Bold faces, for the
generic families). Do not commit locally generated baselines.

1. Push the branch under review to `visual-baselines/<card-id>`
   (`git push origin HEAD:visual-baselines/<card-id>`), or run the *Visual baselines* workflow
   by hand on the branch. `.github/workflows/visual-baselines.yml` renders every screen on the
   three engines with `--update-snapshots=all` and uploads the `visual-baselines` artifact. It
   prints the sha256 of each PNG in the job summary. It never runs on master or on a pull
   request.
2. `gh run download <run-id> -n visual-baselines -D tests/e2e/web/visual.spec.ts-snapshots`
3. Review the diff image by image, then commit, and delete the `visual-baselines/<card-id>`
   branch. An unexpected change is a defect, not a new baseline.

## Performance budgets (`performance.spec.ts`, QA-002e)

Two budgets from QA-002 criterion 6. Both are `expect` assertions, so going over either one
fails the `e2e` job on every engine. Neither is a figure that only lands in a report.

| Budget | Measured from → to (page clock) | Asserted on |
|---|---|---|
| Vault load < 2000 ms, 100 resources | end of the `POST /auth/unlock` response → first painted frame listing all 100 rows, folder and tag names resolved | every one of 5 samples |
| Search < 100 ms | the app's `fetch()` call for the debounced term → painted frame with the matching rows and count | median of 5 samples; each sample < 1000 ms; each typing burst sends exactly 1 request |

**What is excluded on purpose.** The unlock itself is a different operation with its own
budget (ADR-009 #937): prelogin, the Argon2id derivation, and the `/auth/unlock` round trip.
Every sample still records it (`derivationMs`, `unlockRttMs`), but it is not in the 2 s.
Likewise, the debounce window (last keystroke → request, `debounceWindowMs`) is recorded but
not asserted. It is about 305 ms because `SEARCH_DEBOUNCE_MS = 300` (FE-003c). Architect
decided on `t_c02b7770` (2026-12-30, option A): "search debounce < 100 ms" bounds the answer
once the debounce has fired (request → matching rows painted), and a burst typed faster than
the debounce must send exactly one request. The 300 ms window is a UX setting: recorded on
every run, with no budget.

**How it is measured** (`support/perf.ts`): an init script records `submit` and `input`
events, every `fetch()` call, and a snapshot of the vault list after each DOM mutation. Each
snapshot is stamped again on the next animation frame ("painted"). Response ends come from
Resource Timing. The runner's wall clock is never used. Search starts at the `fetch()` call
rather than at Resource Timing's `startTime`, because WebKit starts that entry only *after* a
Playwright route handler. The search control caught this on CI: a 150 ms injected delay was
measured as 19 ms.

**Non-vacuity.** `control: …` tests delay `GET /api/v1/resources` past each budget with
`page.route` and require the measurement to exceed it.

**Dispersion and margin.** Full tables and source-log digests are in
`tests/evidence/t_c02b7770/dispersion.txt`, regenerated from the CI job logs by
`regen-dispersion.sh`. CI ran 4 runs × 15 samples per engine; the vault load on 100 rows
needed a `listAll` spike, see the note below.

| Metric (ms) | Chromium CI | Firefox CI | WebKit CI | worst local (qa host) |
|---|---|---|---|---|
| vault load, max | 126.8 | 245 | 159 | 433 (Firefox) |
| search, p95 / max | 27.2 / 223.7 | 23 / 24 | 20 / 24 | 56 / 62 (Firefox) |
| debounce window, max (recorded) | 311.3 | 342 | 308 | 362 (Firefox) |

- Vault load: the worst sample is 245 ms on CI and 433 ms locally, against a 2000 ms budget
  (8× and 4.6× margin). Every sample is asserted.
- Search: 178 of the 180 CI search samples (both PRs, runs 2–4) took ≤ 27.2 ms. The other
  two were Chromium: 42.7 ms (run 52814504648) and 223.7 ms between neighbours at 9–27 ms
  (run 52808302679). Holding every sample to 100 ms would have failed the job on that one-off
  stall, so the budget applies to the median of 5 samples instead (3.7× margin over the CI p95,
  1.8× over the worst local p95). A 1000 ms per-sample ceiling still catches a real stall.
- If a budget turns out not to hold on the runner, report it as a decision (raise the
  threshold or change the architecture). Do not loosen or skip the assertion.

**Vault size.** Until `t_fc019d5c` (PR #229, merged in `e0d60bf`), `/vault` listed only the
first API page (20 of 100) and the vault load could not reach its end condition. The CI figures
in the table come from draft PR #228 (closed, `DO NOT MERGE`), which fetched every page through
a `listAll()` spike. Since `e0d60bf`, master itself lists all 100 rows, and this PR's CI run on
master measures the real fix (`tests/evidence/t_c02b7770/README.md`).

### Large vault (1 000 resources, `performance-large.spec.ts`, `t_a1ee8fa8`)

Same page-clock probes as above, on a vault ten times larger. The 1 000 resources carry real
ADR-010 encrypted secrets (`support/api.ts`), and they are seeded once per file in `beforeAll`.
Each sample uses its own search term or tag, so the query cache never answers it.

| Budget (frozen, architect decision A1/A2/A3 on `t_a1ee8fa8`) | Measured from → to (page clock) | Asserted on |
|---|---|---|
| Vault load < 2000 ms, 1 000 resources | end of `POST /auth/unlock` → first painted frame listing all 1 000 rows, names resolved (11 sequential `GET /api/v1/resources` pages) | median of 7; each sample < 5000 ms; 11 list requests |
| Search < 150 ms (200 ms until t_87e6d6ca) | debounced `fetch()` call → matching rows painted | median of 7; each sample < 1000 ms; 1 request per burst |
| Tag filter < 1000 ms | click on the sidebar tag → 125 tagged rows and count painted (no debounce on this path, so the click is the start) | median of 7; each sample < 2000 ms; 2 list requests |

CI ran 3 times × 7 samples per engine, and the local runs used Chromium and Firefox (WebKit cannot
be launched on the qa host). The table below shows the worst engine. The full tables are in
`tests/evidence/t_a1ee8fa8/dispersion.txt`.

| Metric (ms) | CI median | CI worst run median | CI max | local max |
|---|---|---|---|---|
| vault load | 894–1097 | 1169 (WebKit) | 1368 (Chromium) | 9802 (Firefox, host stall; next worst 2571) |
| search | 36–86 | 89 (Firefox) | 101 (Firefox) | 171 (Firefox) |
| tag filter | 338–428 | 496 (Firefox) | 640 (Firefox) | 779 (Firefox) |

Local run medians stay at or below 1462 ms (vault load), 116 ms (search) and 527 ms (tag filter).
The 9802 ms sample came while the host stalled: the `/auth/unlock` round trip of that same sample
took 1276 ms, against 26–33 ms for its neighbours. That is why the vault load, like the search,
carries its tight bound on the median and only a loose ceiling per sample.

The search budget went from 200 to 150 ms with the render optimization `t_87e6d6ca` (architect
decision on that card). It was not set back to 100 ms, because the worst CI run median on that
branch is 94 ms (Firefox), a 6 % margin that would make the test flaky. 150 ms is about 1.6 × that
figure. What remains is the browser tearing down the 1 000-row body, and list virtualization is out
of scope for V1 (same decision).

`QA-PERF` lines also record, with no budget: the list fetch time, the debounce window (at 1 000 rows
it is 339–554 ms on CI, against about 305 ms at 100 rows), and the two halves of the tag filter:
click → `fetch()` (100–486 ms) and `fetch()` → painted. The click → `fetch()` half is React work
only, and it scales with the row count (see the evidence README, scaling probe).

## Evidence (criterion 3)

Configured once in `playwright.config.ts` for every project, so the QA-002 sub-cards get it
without extra setup:

- `trace: 'retain-on-failure'` → `test-results/<test>/trace.zip`
- `screenshot: 'only-on-failure'`, `video: 'retain-on-failure'`
- HTML report in `playwright-report/`, JSON report in `test-results/report.json`
- each CI `e2e-engine (<engine>)` job uploads `playwright-report/` and `test-results/` as
  `playwright-report-<engine>` with `if: always()` (14-day retention), so a failing run keeps
  its report; the `e2e` job uploads the merged report of the three as `playwright-report`.

Traces and videos of a failed test contain the synthetic per-run values typed or revealed
during it (master password, seeded secret). They are valid only against the ephemeral
E2E database, which is deleted when the run ends; never commit them.

## Writing a new spec

```ts
import { test, expect } from './support/fixtures';
import { syntheticName } from './support/synthetic';

test('my flow', async ({ page, ui, seed }) => {
  const session = await seed.seedAccount(); // register + unlock through the API
  const resource = await seed.createResource(session, { name: syntheticName('demo') });
  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(ui.vaultRow(page, resource.name)).toBeVisible();
});
```

- Reach authenticated screens by clicking, never with `page.goto`: a reload drops the
  in-memory session (SEC-001).
  - `ui.openFromNav(page, 'Vault' | 'Folders' | 'Tags' | 'Generator' | 'Settings')` clicks the
    sidebar's primary nav link (`navigation` "Primary", `t_8654c4d8`), then checks the URL,
    `aria-current="page"` on the link, an `h1`, and that the document was not reloaded (a
    marker set on `window` before the click must survive it).
  - `ui.openShellRoute(page, route, resourceName?)` does the same for any shell route,
    following the in-page link for sub-screens (`/resources/new` ← "New resource",
    `/resources/:id` ← the vault row's "Open …", `/settings/change-password` ← Settings).
  - `ui.navigateInApp(page, path)` (`history.pushState`) is kept for the pre-auth screens
    only (`/login`, `/register` after Lock), which the unlock screen does not link to.
- Unlocks run Argon2id in the browser; use `DERIVATION_TIMEOUT_MS` for waits that follow
  one.

## Run

```bash
pnpm test:e2e:install                     # once: browser binaries
pnpm exec playwright test --project=web-chromium
pnpm test:e2e                             # whole matrix: engine checks + web flows × 3 engines
pnpm test:e2e:report                      # open the last HTML report
```

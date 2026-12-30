# Evidence — QA-002b security E2E (t_ee1e9be0)

Card: `t_ee1e9be0`, QA-002b (security E2E: tampered ciphertext, XSS, CSP). It is card 2 of 5 split
out of `t_6fabf929` and builds on the QA-002a harness (`t_6adb0178`, `t_30981437`).

Specs: `tests/e2e/web/security-tamper.spec.ts`, `security-xss.spec.ts`, `security-csp.spec.ts`, and the
helpers in `tests/e2e/web/support/security.ts`. `support/api.ts` gains `seedAccountWithVaultKeyBytes`,
`overwriteResourceSecretFields`, and the `description` / `payloadExtras` seed inputs.

## Criterion 1: tampered ciphertext

**Deviation from the card's wording, stated rather than hidden.** The card says "modify a ciphertext in
`localStorage`". On master the Web UI keeps no ciphertext in Web Storage, by design (SEC-001;
`apps/web/src/api/tokenStore.ts`, `SessionProvider.tsx`, `ResourceDetailModal.tsx`). The vault key is a
non-extractable CryptoKey held in memory, and each secret is fetched at click time. The first test pins
that premise: after unlock and Reveal, IndexedDB has no database, and Web Storage holds none of the
ciphertext, IV, tag, resource id, key or plaintext, nor any `secret|cipher|vault` key. The tamper is
therefore applied where a ciphertext can really be altered:

- **at rest**, in the server record, overwritten through `PATCH` (the server checks only the ADR-010 §9
  sizes): ciphertext bit flips (first and last byte), a tag bit flip, an IV bit flip, a truncated ciphertext;
- **in transit**, in the API response via `page.route`: another resource's ciphertext (AAD swap, ADR-010
  §4), non-base64, an IV of the wrong size, an empty ciphertext, missing or null fields.

What "fails cleanly" means, for each variant: the one generic alert `Could not decrypt this password.`
(ADR-010 §7), shown for both Reveal and Copy password, with no secret element. There is no technical trace
in the dialog or the page. There is no uncaught error and no console error or warning. The same session
then reveals an intact resource (no crash). Finally, none of these appears in the console (text and
serialised arguments), the DOM (`outerHTML` with attributes), the text, the title, the URL, Web Storage or
any request URL: the vault key (hex, base64 or base64url, every 16-character window), the plaintext (in
full and every 12-character window), or the original and tampered ciphertext.

## Criterion 2: XSS

Each payload combines `<img onerror>`, `<script>`, an attribute break-out into `<svg onload>`, an
`<a href="javascript:">` and a literal `&lt;b&gt;`. Every injected tag carries `data-xss`. The URI field also
starts with `javascript:`. Payloads go into name, username, URI, description (notes) and password, both
through the form and through the API (stored injection), plus a tag name, a folder name and the search box.
Since master `af4e63c` (FE-003i, merged into this branch) the vault also shows a notice when an optimistic
edit is rolled back, and that notice names the resource. The form test forces that case with a `PATCH`
answered `400`.

Two checks run on the vault list, the detail modal, Reveal, the search echo, the edit form, the
rolled-back edit notice and the Tags screen:

- **rendering**: `toHaveText` / `toHaveValue` equal the payload character for character;
- **no execution**: no `__xssHit` call (binding), no `on*` attribute, no `data-xss` element, no inline or
  foreign script, no `javascript:` URL, no iframe/object/embed, no uncaught error, and no request for the
  `src=x` image.

Custom fields do not exist in the resource model on master. Their only slot is the extra keys of the
ADR-010 payload, so those are seeded with payloads. They are never rendered, and Reveal shows only the
password, literally.

## Criterion 3: CSP

Two defects were found and are pinned with `test.fail()` against card `t_c1c9b52e` (architect, triage):

1. **No CSP is served.** There is no header (vite preview, the API) and no meta tag in `index.html`. A
   deliberate inline `<script>` and an inline `onclick` both execute, and no `securitypolicyviolation`
   event is raised.
2. **The SEC-001 policy as written (`script-src 'self'; object-src 'none'`) blocks the Argon2id WASM.**
   The violation is `{script-src, wasm-eval}`. The first registration never completes, in Chromium and in
   Firefox.

Positive control: with the SEC-001 policy served as a document response header, the deliberate violations
are blocked and reported (at least 2 enforced `script-src` events). With the candidate policy
(`script-src 'self' 'wasm-unsafe-eval'; object-src 'none'`), the full nominal journey (register → unlock →
create through the form → reveal → lock → unlock) raises zero violations and no CSP console line. The
candidate policy feeds the decision on `t_c1c9b52e`. It is not a protection the app serves.

A side finding went to card `t_3e3fbc0f` (frontend, triage): when the WASM is blocked, the register form
stays on "Deriving key…" indefinitely, with every field disabled and no error shown.

## Mutation run (every security assertion must turn red)

The tooling is `make-mutations.py` (it writes `mutations/*.patch` and `mutations/INDEX.tsv`) and
`run-mutations.sh` (it applies one patch, runs the test that must catch it on `web-chromium`, then reverts
it). Results: `mutation-baseline.txt` (no mutation: **18/18 green**) and `mutation-results.txt`
(**18/18 killed**, 0 survived). Both were run at HEAD `24cc4b6`, which is the branch with origin/master
`af4e63c` merged in, and the patches were regenerated against that tree. The first run, at `e5e7c71` before
the merge, gave 17/17 for the same mutations minus X7. Each kill was checked against the assertion that
failed:

| Mutation | Weakens | Killed by |
|---|---|---|
| T1 | failed decryption `console.error`s the record + exception | no console error/warning |
| T2 | the alert carries the stack | the alert text is exactly the generic message |
| T3 | Reveal rethrows | no uncaught error |
| T4 | the alert stays generic, a status line shows the stack | no technical trace in the dialog |
| T5 | `console.debug` (not error) of the failed ciphertext | console leak check (needle) |
| T6 | the failed ciphertext is left in a DOM attribute | page-surface leak check (needle) |
| H1 | harness: in-transit tamper is a no-op | Reveal must fail (generic alert) |
| X1 / X2 / X4 / X5 | name / description / password / search echo rendered as HTML | literal rendering |
| X3 | the URI rendered as a link (`javascript:` kept) | DOM scan: `javascript:` URL |
| X6 | hidden HTML sink while the visible cell stays literal | DOM scan: marker + `on*` (execution check alone) |
| X7 | the rolled-back edit notice renders its message (resource name) as HTML | literal rendering of the notice |
| C1 | inline script in `index.html` | no violation on the nominal journey |
| C2 | a CSP meta is shipped (the defect is fixed) | the 2 `test.fail` pins turn red |
| C3 | SEC-001 amended with `'wasm-unsafe-eval'` | the compatibility pin turns red |
| H2 | harness: policy never served | positive control (inline scripts must be blocked) |

The detectors also carry their own positive-control tests, which run in every suite run:

- the leak needles catch a key leaked as hex, base64 or base64url, and a plaintext fragment, in both the
  console and the DOM;
- the XSS scan catches a payload parsed through `innerHTML` (marker, handler, `javascript:`, execution,
  `src=x`).

## Engines

The security specs ran locally on Chromium and Firefox (Playwright 1.63, Node 22): 20 tests per engine.
`full-run-chromium-firefox.txt` is the whole local suite at `24cc4b6` (after the master merge): 84 passed and
2 skipped, exit 0. WebKit cannot launch on this host because system libraries are missing (known,
`t_c3b98d8e`), so the WebKit evidence comes from CI. The runs below were taken before the master merge.
The CI run of the final head is recorded on the card and the PR, because a file committed here cannot
cite the run its own commit triggers.

- **PR #209 green run**: run 52755934774, `e2e` job 163284471209 at head `881d4a9`. 126 passed and
  3 skipped across the engine projects and the 3 web projects. The security specs ran on `web-webkit`.
  The job log's sha256 is `705cf25b04ca861855892025a2685cadcbcae88737cdfc340f9a42ef8cbc2cab`.
- **Negative control**: draft PR #212 (closed without merge, branch deleted, the commit is kept as
  `refs/pull/212/head` = `9fc667c`). It applies product mutations X1, T1 and C1 on top of `881d4a9`. In run
  52756011245, `e2e` job 163284715441, the result was **45 failed**, 81 passed and 3 skipped. That is exactly
  15 security tests × 3 engines and nothing else:
  - the 10 tamper variants;
  - 3 XSS tests. The positive control and the form test fail at their first DOM scan, because it sees
    C1's inline script. The API test fails on X1, at the vault list;
  - 2 CSP tests (the positive control and the candidate journey both see C1's inline-script violation).

  The `lint-typecheck` job of #212 also went red on the mutated code. The `e2e` log's sha256 is
  `580ac103e285a8e347b8b24335a51f498c21c51113e4d88c13386b7cb1ea6fa3`.

**Engine discrepancy (documented, not hidden).** Test 4 records what each engine observed under the SEC-001
policy (`QA-OBSERVED` lines in the CI log):

| Engine | Registration completes | `securitypolicyviolation` events | CSP console lines |
|---|---|---|---|
| Chromium | no | `script-src:wasm-eval` | 4 |
| Firefox | no | `script-src:wasm-eval` | 6 |
| WebKit | no | **none** | 4 |

WebKit blocks the WASM compile but raises no `securitypolicyviolation` event for it; the refusal shows up
only in the console. The pin fails on every engine either way. The gap matters for the "violations are
reported" decision on `t_c1c9b52e`: a WASM refusal on Safari may not reach an event listener, and possibly
not a report endpoint either (not verified). Inline-script violations do raise the event on WebKit: the
positive control is green there.

## Reproduce

```bash
pnpm install --frozen-lockfile
pnpm exec playwright test --project=web-chromium --project=web-firefox tests/e2e/web/security-*.spec.ts
python3 tests/evidence/t_ee1e9be0/make-mutations.py        # regenerates mutations/ from the sources
bash tests/evidence/t_ee1e9be0/run-all-mutations.sh         # baseline then mutations (~10 min)
```

Logs of failing runs contain only synthetic per-run values (ephemeral E2E database). The two result files
keep each run's first failure line and test counts.

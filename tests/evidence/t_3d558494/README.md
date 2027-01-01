# t_3d558494 — registration warns that a lost master password loses the vault (SEC-001 V6)

Gap from the security review t_72879f5b: SEC-001 Vector 6 lists "Warning at registration" as a
current control, and the recovery kit is out of V1 (ADR-008 C §4), but `/register` showed no such
warning.

## Change

- `apps/web/src/pages/RegisterPage.tsx` — a warning block directly under the master password
  field, rendered from the first paint (before any input, submit still disabled):

  > **Your master password cannot be reset or recovered.** If you lose it, your vault becomes
  > permanently unreadable: nobody, not even the server administrator, can decrypt it, and this
  > version has no account recovery. Keep it somewhere safe.

  It is the master password field's accessible description
  (`aria-describedby="register-password-warning"`); after a password error the field reads
  `register-error register-password-warning` (error first, warning kept). Text lives in
  `REGISTER_MESSAGES.lossWarningLead` / `lossWarningDetail` / `lossWarning`.

- `apps/web/src/auth/auth.css` — `.auth-message--warning` (stripe `--warning`; text stays
  `--foreground` on `--background`, the pairing the contrast sweep already grades in both themes).

### Acknowledgement (qa B1 on PR #281 — SEC-001 V6 as amended by #274)

SEC-001 V6 condition 1 requires a warning **the user must acknowledge**. `RegisterPage.tsx` adds a
required checkbox, after the warning (and the confirm field) and before `Create account`:

> ☐ I understand that my master password cannot be recovered

- The `.check` primitive (`primitives.css`: 24 px target, the whole label toggles the box); visible
  label linked by `for="register-acknowledge"` / `id`; the box's `aria-describedby` is the warning.
  Text in `REGISTER_MESSAGES.acknowledge`. No new CSS.
- Gate: `!acknowledged` is part of `isSubmitDisabled`, so `Create account` stays disabled while the
  box is unticked. `handleSubmit` refuses it a second time, for a submit that bypasses the
  disabled button.
- The state lives in the component only: a remount (leaving /register and coming back) starts
  unticked. Nothing is stored.

## Tests

- `RegisterPage.test.tsx` — 4 tests: the warning is visible before input and before the submit
  button, contains the three claims (cannot be reset/recovered · vault permanently unreadable ·
  no account recovery) as literal regexes, not only via the constant; it is the field's
  accessible description; it stays in the description alongside a mismatch error and after an
  identity (409) error.
- `AuthLayout.test.tsx` — mismatch description updated to error + warning; `--warning` stripe token.
  The mismatch test ticks the acknowledgement before submitting.
- `RegisterPage.test.tsx`, acknowledgement (5 tests): a required, unticked checkbox with a visible
  label linked by for/id, described by the warning, placed after the warning and before the submit;
  unticked with every field filled = `Create account` disabled, and clicking it or pressing Enter
  sends **no request** (asserted on the fetch stub) and runs no derivation; a `submit` event that
  bypasses the disabled button sends nothing, and the same submit does POST once ticked (positive
  control, so the empty wire is the gate and not timing); ticked = enabled and one
  `POST /auth/register`, unticking disables it again; a remount starts unticked. The warning test
  also asserts the warning has no `aria-hidden` (qa's non-blocking M3).
- The UI register flows elsewhere tick the box like a user, with no other change:
  `tests/integration/web/pm-v1-register-unlock.integration.test.tsx` (2 flows), and the e2e
  `support/fixtures.ts` (`ui.register`), `argon2-unavailable.spec.ts` and `security-csp.spec.ts`.
- `routes.a11y.test.tsx` — `/register` axe run with every `aria-describedby` id resolving, the
  warning as accessible description, `aria-valid-attr-value` in `passes`, zero violations and
  zero incomplete. The existing `contrast.a11y.test.ts` sweep parses `auth.css` and grades the new
  rule in both themes. The same test now finds the acknowledgement checkbox by its name, checks its
  description, and asserts axe's `label` rule **passed** on `#register-acknowledge` (graded, not
  skipped).

## Mutation proof

`node tests/evidence/t_3d558494/mutate.cjs` → `mutation-results.txt`: **14/14 mutants killed**.
M1–M8: each claim of the text weakened, warning removed / hidden / unlinked, error dropped from the
description, stripe token swapped. M9–M14, added for qa B1:

| Mutant | Killed by |
|---|---|
| M9 gate dropped from `isSubmitDisabled` | "disabled and sends nothing while unticked", "enables once ticked" |
| M10 `handleSubmit` guard dropped | "refuses a submit that bypasses the disabled button" |
| M11 box starts ticked | 16 tests |
| M12 label not linked by for/id | 15 tests |
| M13 box not `required` | the checkbox test |
| M14 warning `aria-hidden="true"` (qa's M3) | the warning test |

## Visual baselines

`form-register` and `form-register-light` (chromium, firefox, webkit) change: regenerated by the
`Visual baselines` workflow on CI, never locally rendered. After the acknowledgement was added
(qa B1), they were regenerated by run 53176715961 on 846b053 (branch `visual-baselines/t_3d558494`):
exactly these 6 PNGs differ from the previous ones, the other 42 are byte-identical. Reviewed by
eye (dark Chromium, light Firefox, dark WebKit): the checkbox and its label sit between the confirm
field and the disabled `Create account`, aligned, unclipped, in both themes. Cosmetic note: the
`.check` label text renders a little larger than the field labels (the primitive's size).

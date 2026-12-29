# QA review — t_ee73a91a (BE-OPB-5, PR #182)

Reviewer: qa, review round 1 (artifact lens + execution).
Reviewed head: `2e8f9ec5a81a2bc57a9dac87eeca5fd3cf2fc60f`, merged locally onto `origin/master`
`dd8121ae0b1469c48f852dfd4a71804464e49fb5` (master had moved by one web-only commit, t_5d6dda41).
Toolchain: Node v22.23.4, pnpm 9.12.0 (pinned), `pnpm install --frozen-lockfile`.
Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` A §3.2, §3.3, §6, C §8.

## Runs (master + PR, this review)

| Check | Result |
|---|---|
| `pnpm -r run typecheck` | exit 0 (crypto, web, api) |
| api full suite `npx vitest run` | 33 files, 813 passed, rc 0 (`api-full-suite-master-plus-pr.txt`) |
| 4 unlock suites | 71 passed = 27 + 13 + 8 + 23, matches the handoff |
| CI run 52600266251 on 2e8f9ec | 10/10 jobs success. Job logs: api `test:unit` and `test:integration` each 813 passed, `unlock-security` and `wrong-password` appear in both, so the new specs ran in CI |
| `gitleaks detect --no-git` on `tests/evidence/t_ee73a91a` | no leaks found |
| `gitleaks detect --log-opts dd8121a..HEAD` | no leaks found |

## AC mapping (from code, not from the handoff)

- **AC1, order.** `verifyAuthProof()` runs inside one synchronous `db.transaction`: lookup
  (`identifierMatch` + `pickIdentifiedUser`, shared with prelogin) → `lockedUntil > now` returns
  before any HMAC → `createHmac('sha256', serverSalt).update(authProof)` → `timingSafeEqual`.
  Unknown account: `randomBytes(32)` salt and `randomBytes(32)` target, compare runs, no counter.
  One 401 body `{ error: 'Invalid credentials' }`, 401 response schema has `additionalProperties: false`.
  `MAX_FAILED_ATTEMPTS = 5`, `LOCKOUT_DURATION_MS = 15 min`, an expired lockout resets the counter (§6.1).
- **AC2.** The 200 returns `vaultKeyEncrypted/Iv/Tag` base64 of the stored bytes; there is no unwrap.
  `src/` imports nothing from `@password-manager/crypto` and no Argon2 binding (static spec + my grep).
  `unlockVaultKey`/`deriveVaultKey` still exist in `packages/crypto/src/index.ts` (shared library),
  but nothing on the auth path imports them, which is what C §8 and the AC require.
- **AC3.** Success (real client derivation + local unwrap), wrong authProof, wrong master password,
  unknown account (same status, bytes, content-type, header keys), lockout, return to normal with a
  fake `Date`, re-lock, concurrency (12 parallel → exactly 5). Legacy tests: mapped old → new in the
  PR body and in `tests/evidence/t_ee73a91a/README.md`.

## Reviewer mutants (behaviours the implementer's 18 mutants did not examine)

Script `qa-mutants.py`, output `qa-mutants-output.txt`; all files restored (sha256 printed).

| Mutant | Result | Assessment |
|---|---|---|
| Q1 HMAC sha512 instead of sha256 | KILLED | |
| Q2 HMAC key/message swapped | KILLED | |
| Q3 authProof buffer not zeroed after HMAC | SURVIVED | AR-2 best-effort hygiene; the wire string stays in memory anyway. Not an AC. Note. |
| Q4 wire authProof not deleted from `request.body` | SURVIVED | Defence in depth; the trace-level log capture spec shows no leak either way. Note. |
| Q5 lookup without email precedence (`rows[0]`) | SURVIVED (also with `prelogin.test.ts`) | Probed: a username may contain `@` (3–32 chars), so a username equal to another user's email is possible. `probe-collision-output.txt`: real code AND mutant both resolve the victim's email to the victim in both registration orders (SQLite returns the email match first). Equivalent under the current query plan; the line is belt-and-braces. Note. |
| Q6 lockout boundary `>` → `>=` | SURVIVED | Differs only at the exact millisecond `now == locked_until` (stored with 1 s precision). Equivalent for practical purposes; ADR says "while locked_until > now", which the code follows. |
| Q7a extra `serverSalt` in 200 body | SURVIVED | Masked by the response schema (serializer strips it). |
| Q7b same + 200 response schema removed | KILLED | Two-layer check: the combined mutant is caught. |
| Q8 `unlockVaultKey` imported into unlock.ts | KILLED | static C8 spec |
| Q9 `argon2` binding imported | KILLED | |
| Q10 identifier max length not enforced | KILLED | |
| Q11 expired lockout never treated as expired | KILLED | |
| Q12 unknown account skips the compare | KILLED | spy spec |

No surviving mutant hides a defect in the delivered behaviour; none is a blocking condition.

## Bounded caveats (non-blocking, already tracked)

- Web UI login/unlock forms still POST `{ masterPassword, email }` and get 400 after this merge;
  5 web integration tests are `skip`ped with comments naming FE-OPB-1 `t_2d3834a5` (child of this card,
  status todo, handoff comment from backend present). Merge timing is architect's call.
- README / setup docs still describe the legacy unlock: follow-up `t_c92c9e94`.

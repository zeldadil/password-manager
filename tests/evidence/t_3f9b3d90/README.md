# QA review: PR #282, REGISTRATION_ENABLED and the /auth/register limit in the docs (card t_3f9b3d90)

- Reviewer: qa, review round 1 (artifact lens first, then runtime checks). Date: 2027-01-01.
- PR head: `5cae2d94d43d78885f71bb80a5b4303b85cdfa8e`. Base/merge-base: `aeca150`.
- Tested tree: fresh clone, `origin/master` `5f3f19e608f0f1c1fce9e413c18b0d7993387e76` merged with the PR head.
  Merge commit (local only) `b7ef617e`. Between `aeca150` and `5f3f19e` the only new commit is `5f3f19e`, which
  touches only `tests/security/**` and `tests/evidence/t_615c6c79/**` (no API or doc code).
- sha256 of `git diff origin/master..pr282`: `1ad9445ab4d1f6b9e5e89006714798f9f501a964467cc97d1968ba9b57ae40b5`.
- Node v22.23.4 (same major as CI). Scratch SQLite DB, migrated first.

Verdict: **pass-with-conditions**. Condition: follow-up card `t_e9174224` (docs), about stale statements that were
already on master. It is not a defect of this PR.

## 1. Card requirements mapped to text and to what qa observed

| Card requirement | Where in the PR | qa observation (this run) |
|---|---|---|
| Unset, empty or `true` means open (default) | README env row; setup §3 row and pitfall; §9.2 row; §9.10 | Probe B: unset, `""`, `true`, `TRUE`, `" True "` start, register `{}` gives 400 (open) |
| `false` gives a generic 403 (standard message, no reason) | same, plus the §9.10 body | Probe C: `FALSE` and `" false "` close too. Body is the ADR-004 envelope with `You do not have permission to access this resource.`, code `FORBIDDEN`. Identical to §9.10 apart from id and servertime |
| Any other value: the API refuses to start | README row; §3 pitfall; §9.8 row; §9.10 | Probe A: `flase yes 1 0 no off true,false` in development, production and test: rc=1 every time, and the exact message from the doc. The value is never printed |
| Read at startup, `docker compose up -d` after a change | README Docker paragraph, §9.10 step 4 | `docker compose config` with `.env` `REGISTRATION_ENABLED=false` prints `REGISTRATION_ENABLED: "false"`; empty prints `""`. Same as the §9.10 comment. The value is read in `createServer()` (`server.ts`) only |
| Procedure: create the accounts, then `false` in `.env` | README Docker paragraph; §9.10 Procedure; §9.2 row | Present. Step 2 points to the web app `/register` (route is in `apps/web/src/routes.tsx`, and FE-OPB-1 `t_2d3834a5` is done). See condition |
| 20/min per client IP, then 429 + Retry-After | README rows; §3 TRUST_PROXY row; §9.8; §9.10 | Probe D: 201, 409, 409, then 17x 400, and the 21st request gets 429 `retry-after: 60`. After 6 s: `retry-after: 54`. So the count covers 201/400/409 alike. A valid new body is refused 429 while limited |
| Same key as prelogin (TRUST_PROXY, IPv6 /64) | README; §3; §9.10 | Probe F (`TRUST_PROXY=127.0.0.1`): `198.51.100.7` x20 then 429. `::ffff:198.51.100.7` gets 429 (same bucket). `198.51.100.8` gets 400. A spoofed left XFF entry gets 429 (the rightmost entry is used). `2001:db8:1:2::i` x20, then the same /64 gets 429 and another /64 gets 400 |
| Separate budget from prelogin | README; §9.10 | Probe D: prelogin 200 right after the register 429. Probe E (reverse direction, not in the author's run): 20 prelogin 200, the 21st prelogin 429, register after it 400 (not 429) |
| Closed: never 429 | README row; §9.10 | Probe C: 25 requests plus malformed JSON plus a valid body, all 403. Code: `onRequest` throws 403 before `limiter.hit` |
| Accepted risk: 409 enumeration, bounded by the limit | §9.10 | Probe D: 409 `A user with this email already exists` and 409 `This username is already taken`. Both are enumerable. The doc quotes the email message only, which is acceptable |
| Log line (§9.10) | §9.10 | Probe C, production: `{"level":40,…,"statusCode":403,"method":"POST","route":"/auth/register","msg":"Registration is disabled"}`. 28 requests gave 28 lines |
| New TRUST_PROXY warning text (§3) | §3 example | Probe G: the exact text `… every client shares one per-IP rate-limit bucket (prelogin, register)` |
| Web page message on 403/429 | §9.10 | Read in code, not run in a browser (same as the author). In `pmV1.ts` `errorForStatus`, 403 maps to `server` and 429 to `rate-limited`. In `RegisterPage.tsx` `messageFor`, both fall to the `default` case, `Registration failed. Please try again.` This matches the doc |

## 2. Mechanical doc checks (on the merge tree), in `docs-checks.txt`

- `npx markdownlint-cli2@0.14.0` (repo config, 41 files): 0 errors, rc=0.
- `validate-docs.mjs --checks=links --all-md`: 44 ok, 0 errors, PASS. The anchor `#910-close-registration-and-the-register-limit` matches the heading `### 9.10 …` (setup.md line 1270).
- `validate-docs.mjs --checks=policy-hygiene --all-md --include-evidence`: 247 ok, PASS.
- `gitleaks detect --no-git -c .gitleaks.toml` on README.md and setup.md: no leaks found.
- Added lines: 0 strings shaped like 32-byte base64. The only IPs are `0.0.0.0`, `10.0.0.0` and `127.0.0.1`, all already in the text they replace. No LAN IP.
- PR CI (`gh pr checks 282`): all checks pass. At 17:37, when the author wrote "CI fully green", `e2e` was still `in_progress` (job 164662099382, started 17:33:26Z). It passed later. Minor wording inaccuracy, not blocking.

## 3. Findings

- **Condition, follow-up `t_e9174224` (docs):** FE-OPB-1 is done, but the same guide still says the web app cannot
  register. The status table row "Browser login … **Planned** … HTTP 400" sits just below the row this PR adds.
  §7.3 says "The Web UI has no register page". Line ~1419 of setup.md and README lines 243 and 281–287 say the same.
  So an operator reading §9.10 step 2 ("create your accounts in the web app") gets the opposite instruction elsewhere
  in the guide. This text was already on master before the PR, and fixing it means a sweep of both files, so it is
  out of this card's scope.
- Note for the owner of PR #279 (backend), not blocking: `.env.example` says "Registration is also limited to 20
  requests per minute per client IP, whatever this value". With `false` the 403 comes before the limiter, so the
  limit never applies then. The PR #282 text ("When closed, every request gets the 403, never a 429") is the correct
  one.
- Observation, not a docs issue: the 409 body of `/auth/register` is `{"error":"Conflict","message":…}`, not the
  ADR-004 envelope that the 403 and 429 use.
- Leftover from the author's run: the compose stack `pm-docs-reg` is still running (the author reported it). Cleanup
  is for architect or a human. qa did not touch it.

## 4. Not run by qa

Browser pages. A Docker stack: the author ran one, and qa only ran `docker compose config` for the value rendering
plus the same code path through `tsx src/index.ts`. A second proxy in front of Caddy. Real IPv6 sockets: IPv6 was
tested only through X-Forwarded-For behind a trusted proxy.

## Files

- `probe.sh`: the qa probe. Secrets come from `openssl rand` at run time and are never printed; the script checks each
  output for a leak.
- `probe-output.txt`: its transcript.
- `docs-checks.sh` and `docs-checks.txt`: lint, links, hygiene, gitleaks and the compose config render.

# Evidence — t_61eb3e4a: prelogin per-IP limit behind a reverse proxy (ADR-008 C §11)

Decision: t_801ef085 (PR #197). Architect clarification on the card: IPv4-mapped
addresses are keyed as IPv4, the /64 rule is for native IPv6 only; tests (d) and (e).

## What changed

- `apps/services/api/src/client-ip.ts` (new): `parseTrustProxy` / `loadTrustProxy`
  (the `TRUST_PROXY` setting) and `rateLimitKey` (the bucket key).
- `apps/services/api/src/server.ts`: `TRUST_PROXY` is loaded before Fastify is
  built and passed as `trustProxy`; invalid values throw, so the API refuses to start.
  In production without `TRUST_PROXY`, one `warn` line is logged at startup.
- `apps/services/api/src/auth/prelogin.ts`: the limiter key is `rateLimitKey(request.ip)`.
- `.env.example`: `TRUST_PROXY=` with a comment.

## Acceptance criteria → tests

| AC | Rule | Test |
| --- | --- | --- |
| 1 | unset / empty → off | `client-ip.unit.test.ts` "→ false"; AC2 "TRUST_PROXY empty" case |
| 1 | IP / CIDR list → Fastify `trustProxy` | unit "accepts …"; integration "an IP/CIDR list is accepted and reaches Fastify trustProxy" (probe route shows `request.ip`) |
| 1 | `true`, hop counts refused at startup, explicit error | unit "refuses … ('true')", "refuses … (hop count)"; integration "TRUST_PROXY=… → createServer() refuses to start" (production, test, development) |
| 2 | key = `request.ip`, IPv4 as is, mapped → IPv4, native IPv6 → /64 | unit `rateLimitKey` block |
| 2 | one warning at startup in production without `TRUST_PROXY` | integration AC2 block (count = 1 after 3 requests; 0 with `TRUST_PROXY`, 0 outside production) |
| 3a | forged XFF from an unlisted socket ignored | AC3 (a), both with `TRUST_PROXY` unset and with a list that does not contain the socket |
| 3b | listed proxy: 21st call of client A → 429, client B → 200 | AC3 (b) |
| 3c | two IPv6 of one /64 share a bucket; negative control: next /64 passes | AC3 (c), behind a proxy and on direct sockets |
| 3d | two `::ffff:` IPv4 clients have two buckets | AC3 (d) |
| 3e | multi-entry XFF: rightmost non-listed entry is the key, never the leftmost | AC3 (e), two tests |

## Runs (local, this branch)

- `npx vitest run tests/client-ip.unit.test.ts tests/auth/prelogin-trust-proxy.test.ts`: 66 passed
  in round 1; 74 passed in round 2.
- `apps/services/api` full suite: 47 files, 1163 tests passed (round 1); 1171 passed (round 2).
- `pnpm typecheck` (api): clean.
- `node scripts/qa/scan-test-data.mjs`: 14 findings, same as the master baseline (none in the new files).
- `gitleaks detect --log-opts="origin/master..HEAD" --redact`: no leaks.

## Negative controls

`mutants.sh` applies 19 mutants to `src/` (15 in round 1, M16–M19 in round 2), one at
a time, and runs the two suites. All 19 are KILLED (see `mutants-output.txt`), and `src/` is restored afterwards (checked by `diff -r`).
They cover: `trustProxy: true`, `TRUST_PROXY` ignored, hop count 1, raw `request.ip` key,
leftmost XFF key, no mapped conversion, mapped kept raw, /48, full address,
`true` / hop counts / invalid entries accepted, warning removed / in every env / per request.

Re-run: `bash tests/evidence/t_61eb3e4a/mutants.sh "$PWD/tests/evidence/t_61eb3e4a/mutants-output.txt"`.

## Round 2 — qa r1 (comment 1425, attachment 372)

- **D1 (blocking, fixed):** `src/index.ts` calls `createServer()` with no options, and the
  Fastify logger is off outside development, so `server.log.warn` wrote nowhere in
  production. `server.ts` now keeps the resolved logger setting: when it is off, the
  warning goes to stderr (`console.warn`, `[api] warning: …`); when a logger is set, it
  still goes to the logger (level 40). Still once, at startup.
- New tests in `prelogin-trust-proxy.test.ts` (AC2 block):
  - default path (`createTestServer(…, {})`, no `logger` key, as `index.ts`), with
    `console.warn` spied: production + unset/empty → 1 warning, still 1 after 3 prelogins;
    production + `TRUST_PROXY` set → 0; test env → 0;
  - the real entry point, spawned (`node --import tsx src/index.ts`, production, `PORT=0`):
    unset → exactly 1 output line with the warning; `TRUST_PROXY` set → none.
- **Q1 (optional, done):** unit vectors `::1:ffff:c633:6407` → `0:0:0:0::/64` and
  `0:0:0:1:0:ffff:c633:6407` → `0:0:0:1::/64` pin the `h[4] === 0` and `h[3] === 0` conjuncts.
- New mutants M16–M19 (all KILLED): M16 removes the stderr fallback (kills the default-path
  and real-entry-point tests), M17 sends the warning to stderr even when a logger is set,
  M18/M19 drop the `h[4]`/`h[3]` conjuncts.
- `entrypoint-repro.sh` + `entrypoint-repro-output.txt`: qa's manual repro, re-run on this
  branch. Production with `TRUST_PROXY` unset or empty prints 1 TRUST_PROXY line; listed → 0;
  `true` → startup refused, exit 1.
- `0.0.0.0/0` / `::/0`: unchanged — still the architect's call (see below).

## Note for review

`0.0.0.0/0` and `::/0` are valid CIDR ranges, so they are accepted as the ADR's
"IP or CIDR" wording says. They trust every peer, which has the same effect as `true`.
I did not refuse them, because the ADR does not say to. Refusing them is a one-line change
if architect wants it.

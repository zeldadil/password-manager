# QA review — t_9a736039 (BE-OPB-4, PR #179), round 1

Reviewer: qa. Reviewed PR head `1d9e4dcd3b0d901f52e64d944edf3348d58b67c8`, merged locally onto
`origin/master` `bbe2a40` (master moved by one web-only commit after the PR base `026d245`; merge clean).
Node v22.23.4, pnpm 9.12.0, `pnpm install --frozen-lockfile`. Normative reference: ADR-008 A §3.1, §3.1.1,
§6.3, Part C (`architecture/adr/ADR-008-auth-protocol-pm-v1.md` on master).

## Re-executed (own runs, on master + PR)

| Check | Result | File |
|---|---|---|
| prelogin suites (integration+security, unit) | 55/55 passed | `qa-prelogin-tests.txt` |
| full api suite | 31 files, 781/781 passed, rc=0 | `qa-api-full.txt` |
| `tsc --noEmit` (api) | rc=0 | `qa-typecheck.txt` |
| real-process startup (`startup.sh` from the PR) | prod w/o key → exit 1; 31-byte key → exit 1; valid key → HTTP 200 with salt/kdfParams/verifierSecret | `qa-startup-output.txt` |
| gitleaks 8.30.1 `origin/master..pr179` | no leaks found | (console) |
| scan-test-data | 14 findings, identical list to master `bbe2a40` (only header lines differ) | `qa-scan-test-data.txt`, `qa-scan-test-data-master.txt` |
| CI run 52586161972 | success on head 1d9e4dc, 10/10 jobs; `unit` and `integration` job logs both list `prelogin.test.ts (29)` and `prelogin-unit.test.ts (26)` | `ci-prelogin-excerpt.txt` |
| implementer mutants M1–M15 | not re-run (claimed 15/15); a distinct reviewer set was run instead | — |

## Reviewer mutation set Q1–Q14 (`qa-mutants.sh`, output `qa-mutants-output.txt`)

Killed (10): Q1 limit 19/min, Q2 HMAC-SHA512 (nearest alternative hash), Q3/Q4 prefixes without trailing
slash, Q5 no Retry-After, Q6 limiter keyed on /24, Q7 fake kdfParams differ, Q8 canonical-base64 check
removed, Q11 sweep deletes live windows, Q13 ephemeral key in production. No kill was a timeout.

Survived (4) — behaviour correct today (see probes), but unpinned:
- Q9 email-over-username priority removed → follow-up t_b14f6627 (security-relevant: username may equal another account's email).
- Q10 extra NFKC normalisation of the identifier → t_b14f6627.
- Q12 limiter keyed on `X-Forwarded-For` when present (rate-limit bypass) → t_801ef085.
- Q14 identifier max length 254 instead of 320 → t_b14f6627.

## Probes (`qa-probe.test.ts`, output `qa-probe-output.txt`; copied into tests/auth for one run, removed, `git status` clean)

- P1 rotating XFF from one socket: 20×200 then 429 — XFF correctly ignored.
- P2 **reverse-proxy topology**: 20 requests from proxy socket with client A in XFF, then client B through the same proxy → **429**. The per-IP bucket becomes global behind the reverse proxy that `apps/web/dev-proxy.ts` documents for production. ADR-008 does not say how to derive the client IP behind a proxy → architect decision card t_801ef085 (must close before a production release).
- P3 attacker registered first with username = victim's email; prelogin(victim email) returned the **victim's** record. Correct.
- P4 429 reply identical for known and unknown identifiers (body minus servertime/id, header keys).
- P5 in-process median latency known 783.8 µs vs unknown 748.7 µs (n=200 each, one run) — informational only, not network-measurable evidence either way.
- P6 non-ASCII case variants (`ÉLODIE` / `élodie`) give the same fake params.

## AC mapping

1. 200 in all cases with salt/kdfParams/verifierSecret — code (`prelogin.ts` handler, fixed response schema) + tests AC1 block + startup run. Malformed body → 400 and over-limit → 429 are the only other statuses; both are request-dependent, never account-dependent (P4).
2. Fake params = HMAC-SHA256(key, "pm-v1/fake-salt/"‖id)[0..15] and "pm-v1/fake-secret/"‖id [0..31], id lowercased+trimmed, kdfParams = KDF_PARAMS — matches A §3.1.1 literally; independent recomputation in the spec; Q2/Q3/Q4/Q7 killed. Key from `PRELOGIN_FAKE_KEY`, fail-closed in production (real process), malformed refused everywhere, not in repo (git grep), not in logs (trace capture spec, M13/M14).
3. 20/min per socket IP then 429 + RATE_LIMITED + Retry-After; failed_attempts/locked_until unchanged after 30 calls — tests + Q1/Q5/Q11. Caveat: "client IP" behind a reverse proxy (P2) → t_801ef085.

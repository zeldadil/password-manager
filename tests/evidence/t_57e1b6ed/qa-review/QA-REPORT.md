# QA review r1 - t_57e1b6ed / PR #210 (TRUST_PROXY refuses catch-all /0 ranges)

Reviewer: qa. Head reviewed: cb10d2ffbb77bd26adab68c540bb6c07419d8dbb (1 commit on origin/master af4e63c; merge-base == master tip).
Node v22.23.4 (CI major). Clean clone, `pnpm install --frozen-lockfile`.

## AC mapping
- AC1 (refuse any /0 CIDR at startup, 'true'-style error): new check in parseTrustProxy runs after the
  isCidr validity check; prefix is `\d{1,3}` so Number(...)===0 covers /0, /00, /000 for IPv4, IPv6 and
  IPv4-mapped addresses. Message: "TRUST_PROXY must not contain a catch-all range ('<entry>'): ... like 'true'.
  List the IP addresses or CIDR ranges of the reverse proxies instead" - same shape as the 'true' and hop-count
  errors. Startup path: prelogin-trust-proxy integration test, createServer() refuses 0.0.0.0/0, ::/0 and
  <proxy>,10.0.0.0/0 in production/test/development (9 new rows, green in CI).
- AC2 (unit: 0.0.0.0/0, ::/0, 10.0.0.0/0 refused; 10.0.0.0/8, ::1/128 accepted; negative control): present,
  plus variants. Implementer's negative control re-run by qa: identical result (M0 92/92 pass, M1 rule removed
  KILLED 13 failed, M2/M3/M4 KILLED), source restored.
- AC3 (.env.example mentions the refusal): yes, TRUST_PROXY comment lists "catch-all /0 ranges (0.0.0.0/0, ::/0,
  any address/0)" among values refused at startup.

## Execution (qa, local)
- api typecheck: exit 0.
- api vitest full: 47 files, 1189/1189 passed.
- CI run 52754830567 on cb10d2f: conclusion success, all 10 jobs success. unit job log
  (sha256 d4b3f75d729e595c0e192b180804bdd29088a91af114956056d25a4d09aa980d) shows client-ip.unit.test.ts (62 tests)
  and prelogin-trust-proxy.test.ts (30 tests) executed in apps/services/api test:unit; integration job log
  (sha256 e3b3139cd138db7d6631e8127e73957459c5519d3ddcefe15e3a320570cd8ddb) shows both files too.

## Independent mutants (qa-mutants.sh, 2 suites, 92 tests, baseline 92/92)
- Q1 IPv6 only (inverse of M4): KILLED, 7 failed
- Q2 refuse /1 instead of /0: KILLED, 15 failed
- Q3 reuse the generic 'invalid entry' message: KILLED, 12 failed
- Q4 error does not name the entry: KILLED, 10 failed
- Q5 only the first list entry checked: KILLED, 3 failed (unit list case, names-entry case, startup list case)
- Q6 string compare prefix === '0' (misses /00, /000): KILLED, 2 failed
- Q7 IPv4-mapped /0 skipped: KILLED, 1 failed (::ffff:192.0.2.1/0)
- Q8 only 0.0.0.0/:: addresses refused: KILLED, 6 failed
- Q9 `< 1` instead of `=== 0`: SURVIVED - equivalent (prefix is a non-negative integer by isCidr).
- Q10 drop the words "like 'true'" from the message: SURVIVED - wording not pinned; style-only, non-blocking.
No timeouts in any mutant run. Source restored (cmp) and `git status --porcelain` empty afterwards.

## Bounded caveats (non-blocking)
1. Exact wording of the 'true' analogy is not asserted (Q10). Tests pin the prefix "must not contain a
   catch-all range ('<entry>')", which is what an operator needs.
2. Out of scope per card, flagged by backend for architect: covering sets (0.0.0.0/1,128.0.0.0/1) and
   ::ffff:0:0/96 are still accepted. Minimum-prefix policy = separate architect decision.
3. ADR-008 C section 11 text does not mention /0 yet (architect-owned).

Verdict: pass. PR not merged: architect sign-off + merge remain (section 5.9).

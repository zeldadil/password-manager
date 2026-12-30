# QA review r1 — t_85fbdb70 / PR #199

Reviewed tree: `origin/master` d62460d61eedc006f750e13a6fe435661637073e merged with PR head
94af2ad2eb9f9e6b61a316f894ac880f631b2eca (merge b416e5c, local only). Node v22.23.4, pnpm 9.12.0.

## Runs

- `full-suite.txt`: api vitest 1067/1067, exit 0.
- `typecheck.txt`: `pnpm typecheck` exit 0.
- `gitleaks.txt`: range `origin/master..HEAD` and `tests/evidence/t_85fbdb70` with `--no-git`: no leaks found.
- CI run 52732652293 on the PR head: 10/10 jobs success. The `unit` and `integration` job logs both name
  `proof-strip-on-error` and `change-password.test`.

## Mutants (`qa-mutants.sh` → `qa-mutants.txt`)

Specs run per mutant: `change-password.test.ts`, `proof-strip-on-error.test.ts`, plus the QA probe P3
(`qa-probe-p3.test.ts`, copied into `tests/auth/` for the run only and removed afterwards; `git status` empty at the end).

| Mutant | PR specs | P3 probe |
|---|---|---|
| Q1 change-password clock +16 min | KILLED (AC1 spec, 1 failed) | n/a |
| M2/M3/M4 onError removed per route | KILLED (that route's cases only) | killed |
| M5 change-password strips only oldAuthProof | KILLED | killed |
| QM7 change-password strips only newAuthProof | KILLED | killed |
| M6 strip helper no-op | KILLED (8/9) | killed |
| QM9 helper strips every key | KILLED (probe control) | n/a |
| QM10 hook stage onError → onResponse | KILLED | killed |
| **QM8 hook stage onError → onSend** | **SURVIVED (44/44 PR specs green)** | killed (3/3) |

QM8: with the strip moved to `onSend`, the error handler builds the 400 while `authProof` /
`oldAuthProof` / `newAuthProof` are still on `request.body` (see `qa-probe-p3-out.txt`, section `### QM8`).
The PR's own comments (`strip-proofs.ts`, the three route comments, the spec header) claim the strip happens
before the error handler. The committed spec only observes `onResponse`, which runs after `onSend`, so that
claim is not pinned.

Fastify 5.12.5 source (`lib/reply.js` `onErrorHook`): route `onError` hooks run first and then call
`handleError` → the error handler, so the clean code does what it claims. Only the test pin is missing.

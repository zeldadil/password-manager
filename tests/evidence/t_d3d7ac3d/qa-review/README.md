# QA review — t_d3d7ac3d / PR #178 (BE-OPB-3, POST /auth/register on pm-v1)

Reviewer: qa (independent review of backend's code). Review round 1 (artifact lens + execution).

- PR head reviewed: `2117103ce040a3b813ecdbfcb32e429e31122e07` (parent = master tip `ba148983c3c9`, so head == merge result)
- Toolchain: Node v22.23.4, pnpm 9.12.0 (pinned), `pnpm install --frozen-lockfile`
- Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` (A §1.4, §2.1–§2.3, §4.3; Part C, which changes nothing in §2)

## Re-executed (exit codes are from this run)

| Check | Result | File |
|---|---|---|
| register specs (`register.test.ts` + `register-body.unit.test.ts`) | 101/101, rc 0 | `vitest-register.txt` |
| full api suite | 29 files, 726/726, rc 0 | `vitest-api-full.txt` |
| `tsc --noEmit` (api) | rc 0, no output | `typecheck.txt` |
| web integration (`test:integration:web`) | 3 files, 18/18, rc 0 | `web-integration.txt` |
| CI run 52576889433 | `success`, 10 jobs green, headSha = reviewed head; unit job log shows `register.test.ts (78 tests)` + `register-body.unit.test.ts (23 tests)` and `Tests 726 passed` for api (job log sha256 3889340c5f8ce1fdb047a1c1a335577e3a6d68367e0c47e37ff987e8d59ee628, not attached) | — |
| gitleaks (`--no-git` on PR evidence dir; git mode `origin/master..HEAD`) | no leaks found | — |

## AC mapping

- **AC1** — `validateRegisterBody` runs on the raw parsed JSON. `password` and `masterPassword` give 400 naming the field (preValidation, also on the legacy 3-field body). Any unknown key gives 400, including a client `serverSalt`, `constructor` and `__proto__` (P1–P3). `kdfParams` must be `===` per key, with no extra or missing key. Base64 is strict, padded and canonical. Sizes are exact: 16/32/32/12/16, plus 32 for `vaultKeyEncrypted`. Email or username duplicates give 409 (case-insensitive), and the UNIQUE race gives 409, not 500.
- **AC2** — `serverSalt = randomBytes(32)`, `verifierHash = createHmac('sha256', serverSalt).update(authProof)`. The decoded proof is zeroed and the wire copy is deleted. The security spec checks the DB row, the DB/WAL files, all replies, trace-level pino logs and `console.*` across the 201, 409 and 400 paths, with non-vacuous log assertions.
- **AC3** — The 201 reply is exactly `{id,email,username,kdfParams}`, pinned by a response schema with `additionalProperties:false` plus key-set and no-binary-material specs. All rejection cases are exercised over HTTP (`it.each`, 60+ cases).

## Mutation probes (`mutate.py`, `mutate-combo.py`)

There are 27 single mutants. 21 were killed, each by the spec that pins the mutated behaviour; no timeouts were seen. 6 survived. Five of them were shown equivalent by a combined mutant (`mutation-combo.txt`, 4/4 killed); the sixth (M19) is defence in depth:

- M04 (padding optional) and M05 (url-safe alphabet) survive because the canonical round-trip still rejects. With the round-trip also removed (C1/C2), the padding and alphabet specs fail.
- M20 (response schema open) and M20b (reply adds `verifierHash`) each survive alone, because the serializer strips the extra field. Both together (C3) are killed.
- M23 (no username pre-check) survives because the UNIQUE constraint still gives 409. With the catch also removed (C4), the case-only duplicate username spec fails.
- M19 (`delete request.body.authProof` removed) is defence in depth. Nothing downstream reads the body, so no spec can observe it.

Notably, logging the raw body is killed on both paths: the handler path (M16) and the preValidation/400 path (M18). `console.debug` of the hex proof is killed too (M17).

## HTTP probes (`qa-probe.test.ts`, output `http-probes.txt`)

P1–P5 and P9 behave as specified (400). P4 also checks the legacy password string and authProof are absent from the logs of a preValidation 400. Observations outside this card's ACs, routed to architect on t_81f9fca6:

- P6: a username may equal another account's email, so one identifier can match two rows under A §3.2.
- P10: usernames are not trimmed.
- P7: emails have no maximum length.

## Not done

- No browser/E2E run beyond CI's `e2e` job (green).
- No load or race test beyond the PR's spy-forced race spec.

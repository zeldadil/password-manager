# ADR-009: Browser Argon2id Library — `argon2-browser` (pinned), `hash-wasm` as Fallback

**Status:** Proposed (implementation delivered by `t_d31b31ee`; acceptance by Architect + QA)
**Date:** 2026-12-29
**Author:** Backend & Security Engineer (card `t_d31b31ee`)
**Decision-Makers:** Ze / project owner (library choice, decision #388 on `t_b37ce45a`, 2026-10-02);
Architect + QA (review of this record)
**References:** SEC-001 Decision 1 (`KDF_PARAMS`); ADR-008 Part C §3 (browser library) and §7 (mobile
Safari); RFC 9106 §5.3; kanban `t_b37ce45a` (evidence #384, #387, QA verdict #531, attachments 147–150),
`t_bc8335fe` (maintenance status), `t_3f1b0521` (human gate, closed 2026-12-29)

---

## 1. Context

ADR-008 (pm-v1, Option B) moves all key derivation to the client: the browser runs Argon2id with
SEC-001's parameters (Argon2id v1.3, m = 65536 KiB, t = 3, p = 4, 32-byte output). The browser output
must be byte-identical to what the server binding (`argon2` npm package, libargon2) produces for the same
inputs, on every engine we ship to, otherwise a user cannot unlock.

Two WASM libraries were measured on `t_b37ce45a` (QA, comments #384 and #387, re-verified in verdict
#531):

| | `argon2-browser` 1.18.0 | `hash-wasm` 4.12.0 |
|---|---|---|
| Output vs. server binding, SEC-001 params | identical, 30/30 runs per engine | identical, 30/30 runs per engine |
| RFC 9106 §5.3 vector (secret + associated data) | reproducible (API exposes `secret` and `ad`) | **not reproducible** through its API (no associated-data parameter) |
| Peak memory added per derivation — Chromium 153 | **+76 MiB** | +141 MiB |
| Peak memory added per derivation — Firefox 155 | **+68 MiB** | +205 MiB |
| Time, median warm — Chromium / Firefox | 468 ms / 312 ms | 331 ms / 328 ms |
| Maintenance | stale: last release 1.18.0 (npm, 2021-06-05), last upstream commit 2021-11-13, no known CVE | maintained |

(60/60 correct runs per engine in total: 30 per library. WebKit could not be launched on the measuring
host — missing system libraries.)

## 2. Decision

1. **`argon2-browser` is the browser Argon2id library**, pinned to the exact version **1.18.0**
   (Ze, #388). Criterion "actively maintained" is explicitly relaxed to "maintained-but-stale, no known
   CVE" (Ze's condition 1; status recorded on `t_bc8335fe`). The deciding factor is memory: about half of
   `hash-wasm`'s footprint, which matters most on mobile Safari.
2. **Exact pin, locked integrity.** `packages/crypto/package.json` declares `"argon2-browser": "1.18.0"`
   (no range). The repository uses pnpm, so the lock is `pnpm-lock.yaml`
   (`resolution: {integrity: sha512-ImVAGIIt…}`, equal to the npm registry's `dist.integrity` for
   1.18.0) and CI installs with `pnpm install --frozen-lockfile` — the pnpm equivalent of
   `package-lock.json` + `npm ci` named in the card. A unit test fails if the pin becomes a range, if the
   installed version differs, or if the lockfile entry loses its integrity hash.
3. **One source for the parameters.** `packages/crypto/src/kdf-params.ts` (no imports) defines
   `KDF_PARAMS`, `ARGON2_VERSION` (0x13) and `ARGON2_BROWSER_VERSION`. `src/index.ts` re-exports them;
   the client derivation (`t_7a8b2791`) and the conformance check import them. They are never re-typed;
   a unit test fails if the Playwright spec contains the memory cost as a literal.
4. **Permanent conformance check, part of the required `e2e` CI job.**
   `tests/e2e/argon2id-conformance.spec.ts` runs in Chromium, Firefox and WebKit (Playwright 1.63.0) for
   both shipped builds of the library — the package entry (`lib/argon2.js` → `dist/argon2.js` +
   `dist/argon2.wasm`) and `dist/argon2-bundled.min.js` — and requires byte-for-byte equality with:
   - the **RFC 9106 §5.3 Argon2id vector** (secret + associated data), and
   - **SEC-001 vectors** (exact `KDF_PARAMS`; one ASCII and one multi-byte UTF-8 password) whose expected
     tags are frozen from the server binding.

   A negative control (Argon2d instead of Argon2id — the harness bug found in #384) must not match, so
   the comparison cannot pass vacuously. The check verifies correctness only; it does not measure time.
   The companion unit test `packages/crypto/tests/argon2id-conformance.test.ts` re-derives every frozen
   vector with the server binding on each run, so a hand-edited vector or a server-side drift also turns
   CI red: it runs in the `unit` CI job (`pnpm test:unit` → `packages/crypto` script `test:unit`, which
   runs every `packages/crypto` test), together with the pin and no-retype guards of points 2 and 3.
   Vectors live in `packages/crypto/tests/vectors/argon2id-vectors.ts` (public RFC vector +
   synthetic inputs only, AR-4).
5. **`dist/argon2-simd.wasm` is not covered.** Neither default loading path uses it. Any code that loads
   it must first add it to the conformance check.

## 3. Fallback: `hash-wasm`

**Why it was set aside.** Not for correctness — with identical byte inputs and SEC-001 parameters it
matches the server binding byte for byte (`t_b37ce45a` #384; the earlier "mismatch" was a harness bug
that passed `type: 'argon2id'` as a string to the node package, which then silently computed Argon2d).
It was set aside for **memory**: +141 MiB (Chromium) and +205 MiB (Firefox) per derivation against +76
and +68 MiB for `argon2-browser`, i.e. 2–3× more, on the platform (iOS Safari) with the tightest memory
ceiling. Secondary point: its API has no associated-data input, so the full RFC 9106 §5.3 vector cannot be
run through it (pm-v1 uses neither secret nor associated data, so this does not affect the protocol).

**Switch conditions.** Move to `hash-wasm` (new exact pin, same conformance check) if any of these
happens — each requires a short decision record by the project owner, not an agent:

1. A security advisory (CVE / GHSA) affecting `argon2-browser` 1.18.0 with no fixed release.
2. The conformance check fails on a supported engine for `argon2-browser` and the cause is the library
   (not the harness or the parameters).
3. A supported engine stops loading `argon2-browser`'s WASM (e.g. a removed Emscripten runtime feature or
   a CSP the web app or extension cannot relax), or the package becomes unavailable from the registry.
4. The mobile Safari release check (ADR-008 Part C §7, release card `t_bf583105`) shows that the
   derivation fails, or misses the budget recorded there (#937: cold median ≤ 2 s, worst case ≤ 4 s,
   hash equal to the server binding), with `argon2-browser` but meets it with `hash-wasm`. If both miss
   it, the parameters come back to the project owner (Ze's condition 2), not the library.

**Switch procedure.** Keep `KDF_PARAMS` unchanged (the stored records and the protocol depend on it).
Replace the dependency with an exact pin, change the page harness in the conformance spec to the
`hash-wasm` API, and keep the SEC-001 vectors as they are: they are server-binding outputs, so they are
library-independent and remain the acceptance test. The RFC 9106 §5.3 vector would have to be replaced
by an RFC/reference vector without associated data, recorded in this ADR.

**Equivalence evidence preserved.** QA verdict #531 on `t_b37ce45a` with its four attachments (verified
by Architect on 2026-10-05; sha256 of the stored copies):

- 147 `evidence-t_b37ce45a-qa.md` — `68f7930888dc28270e914bce40527dd4f698716d2a2d779aff07fb8c475354ac`
- 148 `results-browsers.json` — `40f6beb3e968fb1bc3f219e269bc4208aed0dbd6c7a3055a9557a9f182597e08`
- 149 `results-memory.json` — `35ab40ecc3b3d1dcda8d2d83e234faf6664235c0e211c0fb986354ab264427ee`
- 150 `rfc9106-check-independent.cjs` — `56ca0fa9abdda974eed37455f9f122f920a501de2d5c9f7b2edbf7e2f650ba36`

These hash evidence files (measurements and a test script), not any credential. The spike file
`EVIDENCE-t_b37ce45a.md` is RETRACTED and is not evidence.

## 4. Consequences

- Upgrading `argon2-browser` (or switching library) is a deliberate change: edit the pin and
  `ARGON2_BROWSER_VERSION` together, regenerate the lockfile, and the three-engine conformance check must
  pass before merge.
- The `e2e` job now spends a few seconds per engine on Argon2id derivations (64 MiB each).
- The check covers desktop engines only. Playwright's WebKit is not mobile Safari: the phone check stays a
  release blocker (ADR-008 Part C §7), not a development blocker.
- Changing `KDF_PARAMS` breaks the frozen SEC-001 vectors on purpose; under ADR-008 it also means a new
  protocol version.

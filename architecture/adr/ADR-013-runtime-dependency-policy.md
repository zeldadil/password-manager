# ADR-013: Runtime dependency policy for the web app and the extension

- **Status:** Proposed. qa security review required before merge.
- **Date:** 2026-12-31
- **Card:** `t_fd3ed2dc`
- **Decider:** architect (delegated by the project owner).
- **Input:** frontend's vetting report for the UI redesign (`VETTING.md`, attached to card `t_fd3ed2dc`): `motion`,
  `@dnd-kit`, and the libraries it rejected.
- **Origin:** this decision is original to this project.

## Context

The web app decrypts secrets in the page: the unwrapped vault key and decrypted resource secrets live in the same
JavaScript realm as every runtime dependency (ADR-007, ADR-010, SEC-001). Any package in the web bundle can read the
DOM, the in-memory key material reachable from the app, and the clipboard calls, and can make same-origin requests.
The CSP (SEC-001 Vector 3) blocks inline scripts, `eval` and exfiltration to other origins. It does **not** limit what
a bundled package does inside the origin. A dependency in the web bundle therefore has the same trust as our own
crypto code. The same holds for the Firefox extension's background worker and content scripts.

Today the web app has six direct runtime dependencies: React, React DOM, React Router, TanStack Query, Zustand and
`argon2-browser`, plus the workspace crypto package. The project has no written rule for adding one. The UI redesign
raised the question for `motion`. The brief asks for "a small, safe surface rather than a large, fragile product".

## Decision

### §1 Scope

The policy covers every package that ends up in the **shipped browser code**: `dependencies` of `apps/web` and
`apps/browser-firefox`, and anything they bundle. `devDependencies` used only in tests or builds, and API
dependencies, keep the existing controls (lockfile, `dependency-audit` required check, secret scan). The API is a
separate process with no access to decrypted secrets.

### §2 Admission criteria (all required)

1. **Need:** a concrete need that plain CSS, the platform APIs or existing dependencies cannot meet at a reasonable
   cost. Convenience or visual polish alone is not enough.
2. **Licence:** an OSI-approved permissive licence (MIT, BSD, Apache-2.0, ISC). No Commons Clause, source-available
   or non-commercial terms. The repository is public.
3. **Install behaviour:** no `preinstall`, `install` or `postinstall` scripts in the package and its transitive tree,
   unless architect approves a named exception in the lockfile review.
4. **Browser code:** a static scan of the shipped files finds no network calls (`fetch`, XHR, `sendBeacon`,
   WebSocket), no dynamic code (`eval`, `new Function`), no storage access (`localStorage`, `sessionStorage`,
   IndexedDB, cookies), no `postMessage` and no hard-coded URLs. If one is found, the report shows it is unreachable
   from the paths we use, or the package is refused.
5. **CSP:** the package works under the SEC-001 policy unchanged. No inline `<style>` or `<script>` injection on the
   paths we use, and no request to weaken `style-src` or `script-src`.
6. **Supply chain:**
   - the version is pinned **exactly** (no `^` or `~`);
   - the version has been published for at least **14 days** when it is added or upgraded;
   - the maintainer and repository can be identified, with a public source repository that matches the npm tarball;
   - the transitive tree is small, and the report lists every new transitive package.
7. **Audit:** `pnpm audit --prod` (or `npm audit --omit=dev`) shows no known vulnerability of high or critical
   severity.

### §3 Procedure

1. The implementer writes a vetting report against §2, attached to a card. It covers the method, results per
   criterion, the transitive tree and the audit output. Frontend's `VETTING.md` is a good model.
2. architect decides on §2.1 (the need) and records the decision on the card. A package that changes the security
   boundary, for example by touching crypto, storage or messaging, needs an ADR of its own.
3. qa security reviews the report and the lockfile diff, then gives an independent verdict.
4. Only then does a card add the package, in its own PR, with no other change. The PR updates the lockfile and pins
   the exact version.
5. An **upgrade** of an admitted package follows the same rule, minus the need question: 14-day cool-down, scan of
   the diff between versions, audit, and qa verdict.

### §4 Decision on `motion` 15.0.3

- §2.2 to §2.7 pass, according to frontend's report: MIT, no install hooks, no network, `eval` or storage, and
  CSP-compatible if `AnimatePresence mode="popLayout"` and view transitions are avoided. 15.0.3 is past the
  cool-down, and 15.1.0 and 15.0.4 are not.
- **§2.1 fails for now.** The diagnosis is that the redesign problem is the missing design system, not the absence
  of animation. The redesign cards (`t_65a28799`, `t_66e49b6d`, `t_c712af2c`, `t_f64ea39f`) use CSS transitions
  that respect `prefers-reduced-motion`.
- **Decision: deferred, not rejected.** It can be reconsidered once the redesign is merged, on a card that names an
  interaction CSS cannot do well (for example, an animated list reorder). At that point the version must be
  re-vetted, because 15.0.3 may no longer be the right one.
- `@dnd-kit` is not reviewed here. If drag-and-drop of resources into folders is planned as a feature, its card
  goes through §3. The keyboard path for folder moves is already covered by `t_76129850`, without a library.

## Consequences

- The web bundle stays at six runtime dependencies plus the crypto package, unless a need is shown.
- Each new package costs a vetting report and a qa verdict. That cost is intended.
- Existing dependencies are grandfathered. Their next upgrade follows §3.5.

## Rejected alternatives

- **No policy (implementer's choice):** rejected. A package in the bundle has the same reach as our crypto code.
- **qa approval only:** rejected. qa checks the evidence, but the need is an architecture and scope decision.
- **An ADR per package:** rejected as too heavy for small UI packages. An ADR is required only when the package
  changes the security boundary (§3.2).

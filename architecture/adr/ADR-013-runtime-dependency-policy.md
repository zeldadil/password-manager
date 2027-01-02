# ADR-013: Runtime dependency policy for the web app and the extension

- **Status:** Proposed (revision 2, answering the qa fail in comment 1604). qa security review required before merge.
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

- **In scope:** every package whose code is in the **production build output** of `apps/web` or
  `apps/browser-firefox`, whatever its `package.json` section. Vite bundles anything that browser source imports. A
  `devDependency` imported from `apps/web/src` therefore ships, and it is covered.
- **Out of §2:**
  - the build toolchain (Vite, its plugins, esbuild, TypeScript);
  - test-only packages;
  - API dependencies. The API is a separate process with no access to decrypted secrets.

  These keep the existing controls: lockfile, the `dependency-audit` required check, secret scan, and the
  install-script allow-list of §5.
- **How to check it:** a package is in scope when its code appears in the build output (`vite build`, then search
  `dist/`), or when browser source imports it. When in doubt, it is in scope.

### §2 Admission criteria (all required)

1. **Need:** a concrete need that plain CSS, the platform APIs or existing dependencies cannot meet at a reasonable
   cost. Convenience or visual polish alone is not enough.
2. **Licence:** an OSI-approved permissive licence (MIT, BSD, Apache-2.0, ISC). No Commons Clause, source-available
   or non-commercial terms. The repository is public.
3. **Install behaviour:** no `preinstall`, `install` or `postinstall` script in the installed tree of the admitted
   package (the package and the transitive packages it brings in), unless architect approves a named exception.
   - **Existing approved exception:** `argon2`, the native Node Argon2id binding. Since `t_5702439c` no server code
     loads it, and since `t_cc710d48` it is a **devDependency** of `packages/crypto`: its only user is the conformance
     reference `packages/crypto/tests/helpers/native-argon2id-reference.ts`. It is in no production tree (the API
     image holds no `argon2` binding) and never in the browser build output, where the browser uses `argon2-browser`
     (ADR-009). It has an `install` hook (`node-gyp-build`), which still runs on every development and CI install, so
     it stays on §5's allow-list. A change to it follows §3.5. *(Revised 2027-01-02, card `t_0c0301f6`: the earlier
     text described it as a server dependency reaching `apps/web`'s production tree.)*
4. **Browser code:** a static scan of the shipped files finds:
   - no network calls (`fetch`, XHR, `sendBeacon`, WebSocket);
   - no dynamic code (`eval`, `new Function`);
   - no storage access (`localStorage`, `sessionStorage`, IndexedDB, cookies);
   - no cross-context messaging (`window.postMessage`, `parent.postMessage`, `message` listeners on `window`,
     `BroadcastChannel`). A private `MessageChannel` used inside the package as a scheduler is allowed, but the report
     must name it;
   - no hard-coded URLs. If one is found, the report shows it is unreachable
     from the paths we use, or the package is refused.
5. **CSP:** the package works under the SEC-001 policy unchanged. No inline `<style>` or `<script>` injection on the
   paths we use, and no request to weaken `style-src` or `script-src`.
6. **Supply chain:**
   - the version is pinned **exactly** (no `^` or `~`);
   - the version has been published for at least **14 days** when it is added or upgraded. Nothing in pnpm 9.12
     enforces this, so the report records the output of `npm view <pkg> time` for the chosen version;
   - the maintainer and repository can be identified, with a public source repository. The report records the
     output of `npm audit signatures`, plus the provenance attestation when the package publishes one;
   - the transitive tree is small, and the report lists every new transitive package.
7. **Audit:** `pnpm audit --prod` (or `npm audit --omit=dev`) shows no known vulnerability of high or critical
   severity.

### §3 Procedure

1. The implementer writes a vetting report against §2, attached to a card. A complete report contains:
   - the method;
   - the result for each criterion;
   - **the list of every new transitive package**, with its licence and install hooks;
   - **the raw scan output** of §2.4;
   - the audit, signature and publish-time outputs of §2.6 and §2.7.

   Frontend's `VETTING.md` is a good start for the method and per-criterion results, but it lacks the transitive
   list and the scan output.
2. architect decides on §2.1 (the need) and records the decision on the card. A package that changes the security
   boundary, for example by touching crypto, storage or messaging, needs an ADR of its own.
3. qa security reviews the report and the lockfile diff, then gives an independent verdict.
4. Only then does a card add the package, in its own PR, with no other change. The PR updates the lockfile and pins
   the exact version.
5. An **upgrade** of an admitted package follows the same rule, minus the need question: 14-day cool-down, scan of
   the diff between versions, audit, and qa verdict. At its next upgrade, a grandfathered dependency's specifier
   becomes **exact**. Five of the six still use `^` today.

### §4 Decision on `motion` 15.0.3

- §2.2 to §2.7 pass, according to frontend's report and qa's independent re-vet (comment 1604):
  - 4 packages, all MIT, with no install hooks, 0 vulnerabilities, and signatures verified;
  - no network access, `eval` or storage;
  - CSP-compatible if `AnimatePresence mode="popLayout"` and view transitions are avoided;
  - `motion-dom` uses a private `MessageChannel` as a repaint scheduler. This is allowed under §2.4, and any re-vet
    must report it.
  - 15.0.3 is past the cool-down, and 15.1.0 and 15.0.4 are not.
- **§2.1 fails for now.** The diagnosis is that the redesign problem is the missing design system, not the absence
  of animation. The redesign cards (`t_65a28799`, `t_66e49b6d`, `t_c712af2c`, `t_f64ea39f`) use CSS transitions
  that respect `prefers-reduced-motion`.
- **Decision: deferred, not rejected.** It can be reconsidered once the redesign is merged, on a card that names an
  interaction CSS cannot do well (for example, an animated list reorder). At that point the version must be
  re-vetted, because 15.0.3 may no longer be the right one.
- `@dnd-kit` is not reviewed here. If drag-and-drop of resources into folders is planned as a feature, its card
  goes through §3. The keyboard path for folder moves is already covered by `t_76129850`, without a library.

### §5 Install scripts across the repository

- qa measured that 5 install hooks run on every `pnpm install`, on developer machines and in CI: `argon2`,
  `better-sqlite3` (API), and `esbuild` three times (build). CI installs with hooks enabled. No current control
  covers this, and it is a larger install-time vector than the browser bundle.
- **Decision:** a repository-wide allow-list. Root `package.json` sets `pnpm.onlyBuiltDependencies` to `argon2`
  (development and test only since `t_cc710d48`, see §2.3),
  `better-sqlite3` and `esbuild` (supported by pnpm 9.12). Any other package's install script is then skipped, and a
  new hook can only run after it is added to that list in a reviewed PR. Backend card `t_8a10e1af` implements this,
  with a CI check that the list has not grown without review.

## Consequences

- The web bundle stays at six runtime dependencies plus the crypto package, unless a need is shown.
- Each new package costs a vetting report and a qa verdict. That cost is intended.
- Existing dependencies are grandfathered. Their next upgrade follows §3.5.

## Rejected alternatives

- **No policy (implementer's choice):** rejected. A package in the bundle has the same reach as our crypto code.
- **qa approval only:** rejected. qa checks the evidence, but the need is an architecture and scope decision.
- **An ADR per package:** rejected as too heavy for small UI packages. An ADR is required only when the package
  changes the security boundary (§3.2).

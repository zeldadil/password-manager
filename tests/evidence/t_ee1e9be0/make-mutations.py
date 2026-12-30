#!/usr/bin/env python3
"""Generate the mutation patches of QA-002b (t_ee1e9be0).

Each mutation is a single textual edit that WEAKENS one protection (or, for the
H* entries, disables one piece of the test harness). The script applies the edit
to a clean checkout, captures `git diff` as `mutations/<id>.patch`, and restores
the file. `run-mutations.sh` then applies each patch, runs the spec/test that
must catch it, and records whether it turned red.

Run from the repository root:  python3 tests/evidence/t_ee1e9be0/make-mutations.py
"""

import pathlib
import subprocess
import sys

ROOT = pathlib.Path.cwd()
OUT = ROOT / "tests/evidence/t_ee1e9be0/mutations"

MODAL = "apps/web/src/components/ResourceDetailModal.tsx"
VAULT = "apps/web/src/pages/VaultPage.tsx"
NOTICES = "apps/web/src/components/SaveNotices.tsx"
INDEX = "apps/web/index.html"
TAMPER = "tests/e2e/web/security-tamper.spec.ts"
CSP = "tests/e2e/web/security-csp.spec.ts"

# id -> (file, old, new, description)
MUTATIONS = {
    # ── criterion 1: tampered ciphertext ──────────────────────────────────
    "T1-console-logs-failed-blob": (
        MODAL,
        """        return payload.password
      } catch {
        // ADR-010 §7: one generic error, whatever the cause.""",
        """        return payload.password
      } catch (err) {
        console.error('decrypt failed', dto, err)
        // ADR-010 §7: one generic error, whatever the cause.""",
        "decryption failure logs the fetched record and the exception to the console",
    ),
    "T2-error-shows-stack": (
        MODAL,
        """      if (stillValid(key)) setError(SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt'])
    } finally {
      if (stillValid(key)) setPending(false)
    }
  }, [vaultKey, decryptNow, stillValid])""",
        """      if (stillValid(key)) setError(`${SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt']} ${(e as Error).stack}`)
    } finally {
      if (stillValid(key)) setPending(false)
    }
  }, [vaultKey, decryptNow, stillValid])""",
        "the Reveal error message carries the exception's stack trace",
    ),
    "T3-reveal-rethrows": (
        MODAL,
        """      if (stillValid(key)) setError(SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt'])
    } finally {
      if (stillValid(key)) setPending(false)
    }
  }, [vaultKey, decryptNow, stillValid])""",
        """      if (stillValid(key)) setError(SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt'])
      throw e
    } finally {
      if (stillValid(key)) setPending(false)
    }
  }, [vaultKey, decryptNow, stillValid])""",
        "a failed Reveal rethrows (uncaught error in the page)",
    ),
    "T4-stack-in-status-line": (
        MODAL,
        """      if (stillValid(key)) setError(SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt'])
    } finally {
      if (stillValid(key)) setPending(false)
    }
  }, [vaultKey, decryptNow, stillValid])""",
        """      if (stillValid(key)) setError(SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt'])
      if (stillValid(key)) setNotice(`Details: ${(e as Error).stack}`)
    } finally {
      if (stillValid(key)) setPending(false)
    }
  }, [vaultKey, decryptNow, stillValid])""",
        "the alert stays generic but a status line next to it shows the stack trace",
    ),
    "T5-console-debug-ciphertext": (
        MODAL,
        """        return payload.password
      } catch {
        // ADR-010 §7: one generic error, whatever the cause.""",
        """        return payload.password
      } catch {
        console.debug('blob', dto.secretCiphertext)
        // ADR-010 §7: one generic error, whatever the cause.""",
        "a debug-level console line (not error/warning) carries the failed ciphertext",
    ),
    "T6-ciphertext-in-dom-attribute": (
        MODAL,
        """        return payload.password
      } catch {
        // ADR-010 §7: one generic error, whatever the cause.""",
        """        return payload.password
      } catch {
        document.body.dataset.lastBlob = dto.secretCiphertext
        // ADR-010 §7: one generic error, whatever the cause.""",
        "the failed ciphertext is left in a DOM attribute (invisible, no console line)",
    ),
    "H1-tamper-disabled": (
        TAMPER,
        "          await rewriteResourceResponse(page, target.id, (record) => variant.tamper(record, tripleOf(controlTriple)));",
        "          await rewriteResourceResponse(page, target.id, (record) => record);",
        "harness: the in-transit tamper is a no-op (the blob reaches the browser intact)",
    ),
    # ── criterion 2: XSS ──────────────────────────────────────────────────
    "X1-vault-name-innerhtml": (
        VAULT,
        """                      {row.name}
                    </Link>""",
        """                      <span dangerouslySetInnerHTML={{ __html: row.name }} />
                    </Link>""",
        "vault list renders the resource name as HTML",
    ),
    "X2-description-innerhtml": (
        MODAL,
        """                  {data.description || <span className="resource-detail__empty">—</span>}""",
        """                  {data.description ? <span dangerouslySetInnerHTML={{ __html: data.description }} /> : <span className="resource-detail__empty">—</span>}""",
        "detail modal renders the description (notes) as HTML",
    ),
    "X3-uri-as-link": (
        MODAL,
        """            <span className="resource-detail__text">{value}</span>""",
        """            {label === 'URI' ? (
              <a className="resource-detail__text" href={value}>
                {value}
              </a>
            ) : (
              <span className="resource-detail__text">{value}</span>
            )}""",
        "detail modal renders the URI as a clickable link (javascript: URL kept)",
    ),
    "X4-password-innerhtml": (
        MODAL,
        """                    <code className="resource-detail__secret notranslate" translate="no">
                      {revealed}
                    </code>""",
        """                    <code
                      className="resource-detail__secret notranslate"
                      translate="no"
                      dangerouslySetInnerHTML={{ __html: revealed }}
                    />""",
        "Reveal renders the decrypted password as HTML",
    ),
    "X5-search-echo-innerhtml": (
        VAULT,
        """        <p className="vault-empty">
          {isSearching ? `No resources match “${trimmedSearch}”.` : 'No resources yet.'}
        </p>""",
        """        <p
          className="vault-empty"
          dangerouslySetInnerHTML={{ __html: isSearching ? `No resources match “${trimmedSearch}”.` : 'No resources yet.' }}
        />""",
        "vault renders the echoed search term as HTML",
    ),
    "X6-hidden-html-sink": (
        VAULT,
        """                  <td className="vault-td" data-th="Username">""",
        """                  <td hidden dangerouslySetInnerHTML={{ __html: row.name }} />
                  <td className="vault-td" data-th="Username">""",
        "a hidden cell parses the name as HTML while the visible cell still renders it literally",
    ),
    "X7-save-notice-innerhtml": (
        NOTICES,
        """          <p>{notice.message}</p>""",
        """          <p dangerouslySetInnerHTML={{ __html: notice.message }} />""",
        "the rolled-back-edit notice (FE-003i) renders its message, which names the resource, as HTML",
    ),
    # ── criterion 3: CSP ──────────────────────────────────────────────────
    "C1-inline-script-in-bundle": (
        INDEX,
        """    <title>Password Manager</title>""",
        """    <title>Password Manager</title>
    <script>window.__qaInlineBoot = true</script>""",
        "the served page carries an inline script (violates script-src 'self')",
    ),
    "C2-meta-csp-shipped": (
        INDEX,
        """    <title>Password Manager</title>""",
        """    <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'wasm-unsafe-eval'; object-src 'none'" />
    <title>Password Manager</title>""",
        "the defect is fixed (a CSP is shipped): the test.fail() pins must turn red",
    ),
    "C3-sec001-policy-amended": (
        CSP,
        """const SEC001_POLICY = "script-src 'self'; object-src 'none'";""",
        """const SEC001_POLICY = "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'";""",
        "SEC-001 amended with 'wasm-unsafe-eval': the compatibility pin must turn red",
    ),
    "H2-policy-not-served": (
        CSP,
        """    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } });""",
        """    await route.fulfill({ response, headers: { ...response.headers() } });""",
        "harness: the policy is never applied (the positive control must catch it)",
    ),
}


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def main() -> int:
    if git("status", "--porcelain", "--", "apps/web").strip():
        print("apps/web has local changes; refusing to generate patches", file=sys.stderr)
        return 1
    OUT.mkdir(parents=True, exist_ok=True)
    index_lines = []
    for mid, (rel, old, new, desc) in MUTATIONS.items():
        path = ROOT / rel
        original = path.read_text()
        if original.count(old) != 1:
            print(f"{mid}: anchor found {original.count(old)} times in {rel}", file=sys.stderr)
            return 1
        path.write_text(original.replace(old, new))
        try:
            diff = git("diff", "--", rel)
        finally:
            path.write_text(original)
        (OUT / f"{mid}.patch").write_text(diff)
        index_lines.append(f"{mid}\t{rel}\t{desc}")
    (OUT / "INDEX.tsv").write_text("\n".join(index_lines) + "\n")
    print(f"{len(MUTATIONS)} patches written to {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

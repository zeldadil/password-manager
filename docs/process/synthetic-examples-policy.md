# Synthetic examples only

Status: in force. Card: DOC-001e.3 (`t_530614fe`). Checked by: `docs-lint` job, step "Policy hygiene".

This repository holds a password manager. Its docs, tests, logs and evidence files are full of
usernames, URLs, vault entries and keys — all of them shown as *examples*. This page says what such an
example may look like. It covers every Markdown file in the repository, `tests/evidence/**` included.
The wider rule for test data (fixtures, seeds, E2E users) is AR-4, in
[TEST_STRATEGY.md §7](../../TEST_STRATEGY.md) and
[SEC-001](../../architecture/adr/SEC-001-threat-model.md); this page applies the same idea to prose.

## The three rules

### 1. Every example is invented

An example describes the shape of the data, never a real instance of it. Do not copy a real
user, colleague, customer, company, vault entry or log line into a doc, even "just to show the format".
Make one up instead, and make it look made up: `user-a`, `test-resource-1`, `Fixture Folder`.

If you need to show real output (a CI log, a terminal session), check it first. Replace anything that
points at a real person or system with a synthetic value, and say in the text that you did.

### 2. Only reserved names for hosts and e-mail addresses

Write hosts and addresses on a TLD that can never be registered:

| Use | For |
|---|---|
| `example.test`, `app.example.test` | the default for URLs and hosts |
| `user-a@example.test` | e-mail addresses |
| `*.invalid` | a host that must fail to resolve |
| `*.example`, `localhost`, `*.localhost` | when the context calls for it |

These TLDs are reserved by [RFC 2606](https://rfc-editor.org/rfc/rfc2606) and
[RFC 6761](https://rfc-editor.org/rfc/rfc6761).

RFC 2606 also reserves example.com, example.net and example.org, but they must not appear in examples here.
They are registered and they resolve, so a test or a copied command can reach a real server. The
project already chose `.test` for that reason ([lessons-learned §8](lessons-learned.md)).
In short: do not use example.com, write `example.test`.

A link to a real reference page is a citation, not an example, and it is fine: an RFC, the OWASP site,
a license text, a vendor's documentation. The check knows a short list of such sites; for any other,
see [Exceptions](#exceptions).

### 3. Nothing that looks like a real secret

Do not paste anything that has the format of a real credential: API tokens, private key blocks, cloud
access keys, JWTs, a long string assigned to `password`/`secret`/`token`. This holds even when the
value is fake, expired or revoked: scanners cannot tell, readers cannot tell, and a "fake" value
copied from a real one is not fake.

When a doc needs a secret in an example, write a placeholder that cannot be mistaken for one, such as
`<api-token>` or `test-secret-<random>`. For crypto, use published test vectors and cite the RFC next to them.
Never write a hash or other derived form of a real secret either: it counts as the secret.

## How CI checks it

The `policy-hygiene` check of [`scripts/qa/validate-docs.mjs`](../../scripts/qa/validate-docs.mjs) runs in the
`docs-lint` job on every tracked `*.md` file:

```bash
node scripts/qa/validate-docs.mjs --checks=policy-hygiene --all-md --include-evidence
```

It fails on a secret-shaped string, a host that is neither reserved nor on its short list of reference
sites, or an e-mail address on a non-reserved domain. A line that describes an anti-pattern (it contains
"forbidden", "never use", "do not use", "must not", "not allowed" or "anti-pattern") is not checked for
hosts or e-mails, so a doc can name what it forbids. Secret shapes are checked on every line.

The check is pattern matching. It can miss an invented-but-realistic name on a reserved TLD, and it
cannot judge whether a person's name is real. Rule 1 is still on the author and the reviewer.

`node scripts/qa/validate-docs.hygiene.selftest.mjs` proves the check catches what it should. CI runs it
in the same job.

## Exceptions

Some findings are false positives: a citation of a reference page, a license attribution, raw evidence stored as
it was captured, or a doc that names the anti-pattern it forbids. They are listed in
[`scripts/qa/validate-docs.hygiene-exceptions.json`](../../scripts/qa/validate-docs.hygiene-exceptions.json).

- One entry waives one finding kind (`domain`, `email` or `secret`) with one exact value, in one file.
  The same value in another file still fails.
- Every entry has a `reason` that says why the match is not real data used as an example.
- An entry that no longer waives anything is printed as a warning, so the list stays current.
- A secret value is never printed in the output, waived or not.

Prefer fixing the doc over adding an entry. Add an entry only when the text is right as it is, and expect
the reviewer to read the reason.

# ADR-014: Bulk import from Firefox and Chrome password exports

- **Status:** Proposed. qa review required before any implementation card starts.
- **Date:** 2027-01-01
- **Card:** `t_bc38e303`. Implementation: `t_3867a774` (CSV parsing module), then `t_810a63ad` (import screen).
  Verification: `t_9bf1a659` (qa). Documentation: `t_59d3c55b` (docs).
- **Decider:** architect (delegated by the project owner, who asked for the feature on 2027-01-01).
- **Normative inputs:** ADR-010 (resource secret format), ADR-003 (data model: which resource fields are plaintext
  metadata), ADR-013 (runtime dependencies), SEC-001 (Vector 3 CSP, Vector 4 logging), ADR-007 (vault key held in
  the client only).
- **Origin:** this decision is original to this project. The two input formats are the public export formats of
  Firefox and Chrome. No code or schema is taken from another password manager.

## Context

Users come from the browser's built-in password manager. Firefox and Chrome both export saved logins as a CSV file
that holds every password **in clear text**. The brief puts import and export in Phase 4. The project owner moved
import forward. Export stays in Phase 4.

Facts on `master` that constrain the design:

1. The vault key exists only in the browser (ADR-007). The server can never encrypt on the user's behalf, so
   encryption has to happen in the browser.
2. A resource carries **plaintext metadata** (`name`, `username`, `uri`, `description`, with server limits of 255,
   255, 2048 and 4000 characters) and **one encrypted secret** (ADR-010: AES-256-GCM over the UTF-8 JSON
   `{"v":1,"password":"…"}`, with unknown keys kept as-is).
3. `POST /api/v1/resources` takes a client-generated UUID v4 `id` and answers 409 if it already exists (ADR-010 §5),
   so a create can be retried safely.

## Decision

### §1 Accepted formats

The first line is the header. It identifies the format by exact column set (order ignored, names compared
case-sensitively after a UTF-8 BOM is stripped):

| Format | Columns | Mapping |
|---|---|---|
| Chrome | `name`, `url`, `username`, `password`, and optionally `note` | `name` → name; `url` → uri; `username` → username; `password` → secret; `note` → see §3 |
| Firefox | `url`, `username`, `password`, `httpRealm`, `formActionOrigin`, `guid`, `timeCreated`, `timeLastUsed`, `timePasswordChanged` | `url` → uri; `username` → username; `password` → secret; name derived from `url` (host without a leading `www.`, or the raw value for non-HTTP schemes such as `android://`); the other columns are ignored |

- Any other header is refused with a clear message that names the two supported formats. There is no generic
  column-mapping screen in this version.
- CSV syntax is RFC 4180: double quotes, escaped quotes, commas and line breaks inside quoted fields, CRLF or LF line
  endings. The file must be UTF-8.
- The parser is project code with no new dependency (ADR-013 §2.1: the need is small and well bounded).

### §2 Limits and validation

- File size up to **5 MiB**, and up to **5,000 data rows**. Larger files are refused before parsing, with the limit
  shown.
- A row is **invalid** when it has the wrong number of fields, an empty `password`, or a field longer than the
  server limit. Invalid rows are skipped and reported by row number and reason. **Reports never contain a password**,
  and never contain the full row.
- Values are imported verbatim: no trimming inside values, and no formula neutralisation. The data is stored and
  displayed as text and is never written back to a spreadsheet.
- `type` is `username-password-uri`, as for a login created by hand. `name` is cut to 255 characters if the derived
  host is longer.

### §3 Notes

A Chrome `note` can contain secrets: recovery codes, PINs, security answers. `description` is plaintext metadata, so
notes are **not** imported into it. A non-empty note is stored **inside the encrypted secret** as the key `notes`:
`{"v":1,"password":"…","notes":"…"}`. This is a valid ADR-010 plaintext, because unknown keys are kept. The import
report says how many notes were stored encrypted. Displaying and editing them belongs to the notes and custom fields
work, which is a separate card. Until that card lands, an edit of the password must keep the `notes` key (ADR-010
§6 requires unknown keys to be preserved on re-encryption, and `apps/web/src/api/resources.ts` does this on `master`
today. `t_9bf1a659` checks that an imported note survives a password change).

### §4 Duplicates

- The duplicate key is the normalised origin of `uri` (scheme, host and port, lower-cased, default port dropped),
  plus the username compared case-insensitively. If `uri` is not a URL, the raw `uri` string is used.
- A row is a duplicate if the key matches an existing resource in the vault (the client already holds all metadata
  through `listAllPages`), or an earlier row of the same file.
- **Default: skip duplicates** and list them in the report, by row number, name and username, without passwords. The
  user can tick "Import duplicates too" before confirming. Existing entries are never updated or overwritten.

### §5 Security rules (all required)

1. The file is read with the File API in the browser. Its content, the parsed rows and the plaintext passwords are
   **never sent to the server**, never written to `localStorage`, `sessionStorage`, IndexedDB or cookies, never
   logged to the console and never included in error telemetry.
2. Each password (and note, per §3) is encrypted with `encryptResourceSecret` and the **unwrapped vault key** (ADR-010
   §1). The server receives only what a manual create sends: plaintext metadata and the ADR-010 ciphertext fields.
3. At the end, or on cancel, lock or navigation, the parsed rows array and the file reference are dropped, and the
   file input is reset. JavaScript strings cannot be zeroed (ADR-010 consequence): the window of exposure is the
   import itself, as with typing.
4. An auto-lock during the import **stops it**. Rows already created stay. The report shows how many were imported,
   and nothing is kept for resuming, because the rows are gone from memory. The user re-runs the import, and §4
   skips what is already there.
5. After a successful import, the screen tells the user the CSV file still holds every password in clear text, and
   asks them to delete it and empty the trash.
6. The CSP is unchanged. No new network destination and no worker are needed.

### §6 API: one create per entry, no batch endpoint

- The client calls the existing `POST /api/v1/resources`, once per row, with at most **4 requests in flight**,
  **through the existing create helper** in `apps/web/src/api/resources.ts`. That helper already encrypts under the
  resource id (ADR-010 §4 AAD), keeps the id across retries, and resolves an ambiguous 409 with a `GET` on the id.
  Each row gets its UUID v4 when the preview is built, so a network retry of the same row cannot create a duplicate.
- A failed row, other than 409 on its own id, is recorded as failed with the HTTP status only, and the import goes
  on. The report lists the failed rows, and the user can retry them in one click: same ids, so retries are safe.
- **Rejected: a batch endpoint.** It would add server surface, a transaction and error model, and size limits, for a
  one-off operation. 5,000 rows at 4 in flight take minutes at most, and qa measures it (`t_9bf1a659`). It can be
  reconsidered if that measurement is unacceptable.

### §7 Where the entries go

The preview lets the user choose a destination folder. The default is the vault root. Tags are not set by the import.

## Consequences

- Users can move from Firefox or Chrome in one step, and the server never sees a clear-text password.
- Notes are preserved but not yet visible. That is acceptable for a short time, because the notes and custom fields
  work is next in line.
- No server change is needed. The work sits in `apps/web`: a parser module, then a screen.

## Rejected alternatives

- **Server-side parsing:** rejected. The server would receive every password in clear text, which breaks ADR-007.
- **Notes into `description`:** rejected. Secrets would end up in plaintext metadata.
- **Updating existing entries on a duplicate:** rejected. An import must never silently change data that is already
  there.
- **A CSV library:** rejected under ADR-013 §2.1. A bounded RFC 4180 parser is small and fully testable.
- **Generic column mapping:** deferred. Two known formats cover the request. Other managers' exports can be added as
  further fixed formats later.

## Acceptance mapping

| Card | Sections |
|---|---|
| `t_3867a774` (frontend, parser) | §1, §2, and the §4 key computation |
| `t_810a63ad` (frontend, screen) | §3, §4 (preview and option), §5, §6, §7 |
| `t_9bf1a659` (qa) | §5 (network capture, storage, console), §2 (hostile files), §6 (duration for 1,000 entries) |
| `t_59d3c55b` (docs) | §1 (how to export from each browser), §5.5 (delete the CSV), §2 and §4 (limits, duplicates) |

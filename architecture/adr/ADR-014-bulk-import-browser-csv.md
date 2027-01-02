# ADR-014: Bulk import from Firefox and Chrome password exports

- **Status:** Accepted (revision 2, qa pass 1751 on `t_bc38e303`, 2027-01-01). Revision 3 (2027-01-02, card
  `t_0c0301f6`): the five parsing precisions of §2, already implemented by `t_3867a774` (PR #293).
- **Date:** 2027-01-01
- **Card:** `t_bc38e303`. Implementation: `t_3867a774` (CSV parsing module), then `t_810a63ad` (import screen).
  Verification: `t_9bf1a659` (qa). Documentation: `t_59d3c55b` (docs). Notes display: `t_5fde00fc` (ADR-016).
- **Decider:** architect (delegated by the project owner, who asked for the feature on 2027-01-01).
- **Normative inputs:** ADR-010 (resource secret format), ADR-003 (data model: which resource fields are plaintext
  metadata), ADR-013 (runtime dependencies), SEC-001 (Vector 3 CSP, Vector 4 logging), ADR-007 (vault key held in
  the client only), ADR-005 §5 (what the extension receives).
- **Origin:** this decision is original to this project. The two input formats are the public export formats of
  Firefox and Chrome. No code or schema is taken from another password manager.
- **Revision 2** answers qa fail 1699 on `t_bc38e303` (B1 to B4 and notes 1 to 7).

## Context

Users come from the browser's built-in password manager. Firefox and Chrome both export saved logins as a CSV file
that holds every password **in clear text**. The brief puts import and export in Phase 4. The project owner moved
import forward. Export stays in Phase 4.

Facts on `master` that constrain the design:

1. The vault key exists only in the browser (ADR-007). The server can never encrypt on the user's behalf, so
   encryption has to happen in the browser.
2. A resource carries **plaintext metadata** (`name`, `username`, `uri`, `description`) and **one encrypted secret**
   (ADR-010: AES-256-GCM over the UTF-8 JSON `{"v":1,"password":"…"}`, with unknown keys kept as-is). **The API sets
   no length limit** on these fields: `name` needs at least one character, and the only other cap is the 1 MiB request
   body. The limits in §2 are therefore **import limits of this ADR**, enforced by the client, and not an API
   contract.
3. `POST /api/v1/resources` takes a client-generated UUID v4 `id` and answers 409 if it already exists (ADR-010 §5),
   so a create can be retried safely.
4. The web client's create helper, `createResource` in `apps/web/src/api/resources.ts`, seals exactly
   `{v:1, password}` and trims `name` and `uri`. Its list helper, `listAllPages`, stops at 50 pages of 100 items and
   then reports `complete: false`.

## Decision

### §1 Accepted formats

The first line is the header. Column names are compared case-sensitively, after a UTF-8 BOM is stripped. Order does
not matter, and **extra columns are ignored**, so a browser that adds a column does not break the import.

| Format | Detected when the header contains | Mapping |
|---|---|---|
| Firefox | `url`, `username`, `password`, `httpRealm` and `formActionOrigin` | `url` → uri; `username` → username; `password` → secret; name derived from `url` (see §2) |
| Chrome | `name`, `url`, `username` and `password`, and no `httpRealm` | `name` → name; `url` → uri; `username` → username; `password` → secret; optional `note` → see §3 |

- A header that matches neither is refused with a clear message that names the two supported formats. There is no
  generic column-mapping screen in this version.
- CSV syntax is RFC 4180: double quotes, escaped quotes, commas and line breaks inside quoted fields, CRLF or LF line
  endings.
- The file is decoded with `TextDecoder('utf-8', { fatal: true })`. Invalid UTF-8 refuses the whole file.
- An unterminated quoted field is a **file error** that refuses the whole file. It is never silently merged with the
  rest of the file into one field.
- The parser is project code with no new dependency (ADR-013 §2.1: the need is small and well bounded).

### §2 Limits and validation

- **File:** at most **5 MiB**, checked before reading. At most **5,000 data rows**, checked **while parsing**, because
  quoted fields can contain line breaks, so lines are not rows. Past either limit, the file is refused with the limit
  shown.
- **Fields (import limits of this ADR):** name at most 255 characters, username 255, uri 2,048, password 4,096, note
  10,000.
- A row is **invalid** when it has an empty `password`, or a field over its limit. Invalid rows are skipped and
  reported by row number and reason (for example "row 17: password empty"). **Reports never contain a password or a
  note**, and never contain the full row.
- **Name:**
  - Firefox has no name column. The name is the host of `url` without a leading `www.`.
  - A Chrome `name` that is empty or only whitespace falls back to that same host.
  - If `url` has no host (for example `android://…`), the raw `url` is used. If that is empty too, the name is the
    username, and then `Imported login <row number>`.
  - A name longer than 255 characters is cut.
- **Values:** `name` and `uri` are trimmed, exactly as in a login created by hand (the create helper does it).
  `username`, `password` and `note` are kept **verbatim**. There is no formula neutralisation: the data is stored and
  displayed as text. The Phase 4 export ADR must neutralise formulas (`=`, `+`, `-`, `@`) when it writes a CSV.
- `type` is `username-password-uri`, as for a login created by hand.
- **Precisions (decided on `t_3867a774`, architect comment 1820 on the implementer's five questions, handoff
  comment 1818, 2027-01-02):**
  1. "Has a host" means a WHATWG special scheme (`http`, `https`, `ftp`, `ws`, `wss`). Any other scheme, such as
     `android://…`, has an opaque host, so the raw `url` is used as the name.
  2. A row whose field count differs from the header's is **invalid** (reason `column-count`): shifted values could
     put a password in the displayed username.
  3. A column the import reads that appears twice in the header refuses the file (`duplicate-column`). A repeated
     column the import does not read is ignored.
  4. Row numbers count data rows from 1. Blank lines are skipped, are not numbered, and do not count toward the
     5,000-row limit.
  5. A misplaced quote (inside an unquoted field, or text after a closing quote) refuses the file, like an
     unterminated quoted field.

### §3 Notes

A Chrome `note` can contain secrets: recovery codes, PINs, security answers. `description` is plaintext metadata, so
notes are **not** imported into it. A non-empty note is stored **inside the encrypted secret** as the key `notes`:
`{"v":1,"password":"…","notes":"…"}`. This is a valid ADR-010 plaintext, because unknown keys are kept.

- **Helper change (in `t_810a63ad`):** `createResource` gains an optional argument that adds extra keys to the sealed
  plaintext (here `notes`), so the sealed object becomes `{v:1, password, ...extra}`. `v` and `password` always win
  over the extra keys. A manual create passes nothing, so its behaviour is unchanged, and a unit test proves it.
- **Editing:** a password change already keeps `notes`. `prepareResourceUpdate` re-seals `{...payload, v:1, password}`,
  as ADR-010 §6 requires. `t_9bf1a659` checks that an imported note survives a password change.
- **Display:** showing and editing notes is defined by ADR-016 (card `t_5fde00fc`). Until it lands, the import report
  says how many notes were stored encrypted, and that they will appear in a later version.
- **Extension:** notes never reach a web page. ADR-005 §5 gives the content script `{username, password}` only.

### §4 Duplicates

- **Key:**
  - The key is the normalised origin of `uri` (scheme, host and port, lower-cased, default port dropped), plus the
    username compared case-insensitively.
  - If `uri` is not a URL, the raw `uri` string is used.
  - If `uri` and `username` are both empty, the name is added to the key, so that such rows are not all duplicates of
    each other.
- A row is a duplicate if its key matches an existing resource in the vault, or an earlier row of the same file.
- **Default: skip duplicates** and list them in the report, by row number, name and username, without passwords. The
  user can tick "Import duplicates too" before confirming. Existing entries are never updated or overwritten.
- **Complete list required:** the existing vault is read with `listAllPages`. If it returns `complete: false` (more
  than 5,000 entries), duplicate detection against the vault is **not available**. The preview then says so, and the
  import stays disabled until the user ticks "Import without checking for duplicates in my vault". Duplicates inside
  the file are still detected.

### §5 Security rules (all required)

1. The file is read with the File API in the browser. Its content, the parsed rows and the plaintext passwords are
   **never sent to the server**, never written to `localStorage`, `sessionStorage`, IndexedDB or cookies, never
   logged to the console and never included in error telemetry.
2. Each password (and note, per §3) is encrypted with `encryptResourceSecret` and the **unwrapped vault key** (ADR-010
   §1). The server receives only what a manual create sends: plaintext metadata and the ADR-010 ciphertext fields.
3. The **preview never renders a password or a note**. It shows name, username, uri and row status only.
4. At the end, or on cancel, lock or navigation, the parsed rows array and the file reference are dropped, and the
   file input is reset. JavaScript strings cannot be zeroed (ADR-010 consequence): the window of exposure is the
   import itself, as with typing.
5. An auto-lock during the import **stops it**. Rows already created stay. The report shows how many were imported,
   and nothing is kept for resuming, because the rows are gone from memory. The user re-runs the import, and §4
   skips what is already there.
6. After a successful import, the screen tells the user the CSV file still holds every password in clear text, and
   asks them to delete it and empty the trash.
7. The CSP is unchanged. No new network destination and no worker are needed.
8. Imported `uri` values are stored as text. A `javascript:` or `data:` URI must never become clickable in the web
   app, and the extension's URL matching must consider only `http` and `https` origins. `t_9bf1a659` checks the web
   app side, and the extension cards inherit the rule.

### §6 API: one create per entry, no batch endpoint

- The client calls the existing `POST /api/v1/resources`, once per row, with at most **4 requests in flight**,
  **through the create helper** (extended as §3 says). That helper already encrypts under the resource id (ADR-010 §4
  AAD), keeps the id across retries, and resolves an ambiguous 409 with a `GET` on the id. Each row gets its UUID v4
  when the preview is built, so a network retry of the same row cannot create a duplicate. POST /resources has no
  rate limiter today, so 4 requests in flight do not hit a 429.
- A failed row, other than 409 on its own id, is recorded as failed with the HTTP status only, and the import goes
  on. The report lists the failed rows, and the user can retry them in one click: same ids, so retries are safe.
- **Rejected: a batch endpoint.** It would add server surface, a transaction and error model, and size limits, for a
  one-off operation. 5,000 rows at 4 in flight take minutes at most, and qa measures it (`t_9bf1a659`). It can be
  reconsidered if that measurement is unacceptable.

### §7 Where the entries go

The preview lets the user choose a destination folder. The default is the vault root. Tags are not set by the import.

## Consequences

- Users can move from Firefox or Chrome in one step, and the server never sees a clear-text password.
- Notes are preserved but not yet visible until ADR-016 (`t_5fde00fc`) lands. The import report says so.
- No server change is needed. The work sits in `apps/web`: a parser module, then a screen and a small helper change.

## Rejected alternatives

- **Server-side parsing:** rejected. The server would receive every password in clear text, which breaks ADR-007.
- **Notes into `description`:** rejected. Secrets would end up in plaintext metadata.
- **Updating existing entries on a duplicate:** rejected. An import must never silently change data that is already
  there.
- **A CSV library:** rejected under ADR-013 §2.1. A bounded RFC 4180 parser is small and fully testable.
- **Generic column mapping:** deferred. Two known formats cover the request. Other managers' exports can be added as
  further fixed formats later.
- **Adding the §2 limits to the API now:** deferred. It would change the ADR-004 contract for every client. The
  import limits protect the import path, and a general API limit can be decided separately.

## Acceptance mapping

| Card | Sections |
|---|---|
| `t_3867a774` (frontend, parser) | §1, §2, and the §4 key computation |
| `t_810a63ad` (frontend, screen) | §3 (helper change), §4 (preview, option, incomplete list), §5, §6, §7 |
| `t_9bf1a659` (qa) | §5 (network capture, storage, console, preview, URIs), §2 (hostile files), §3 (note survives a password change), §6 (duration for 1,000 entries) |
| `t_59d3c55b` (docs) | §1 (how to export from each browser), §5.6 (delete the CSV), §2 and §4 (limits, duplicates) |
| `t_5fde00fc` (ADR-016) | §3 (display and editing of imported notes) |

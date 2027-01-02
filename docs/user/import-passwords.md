# Import your passwords from Firefox or Chrome

Status: **Implemented** on `master` — the import screen (`t_810a63ad`, PR #297) and the CSV reader (`t_3867a774`,
PR #293). Design: [ADR-014](../../architecture/adr/ADR-014-bulk-import-browser-csv.md). Card for this guide:
`t_59d3c55b`.

This guide moves the logins saved in Firefox or Chrome into your vault in one go. You export a CSV file from the
browser, then give that file to the import screen of the app. It is written for users, not developers. Every name,
address and value below is invented.

- [Before you start](#before-you-start)
- [Read this first: the CSV file holds your passwords in clear text](#read-this-first-the-csv-file-holds-your-passwords-in-clear-text)
- [Step 1a: export from Firefox](#step-1a-export-from-firefox)
- [Step 1b: export from Chrome](#step-1b-export-from-chrome)
- [Step 2: import the file into the app](#step-2-import-the-file-into-the-app)
- [Step 3: delete the CSV file](#step-3-delete-the-csv-file)
- [Limits](#limits)
- [Duplicates](#duplicates)
- [Rows and files that are refused](#rows-and-files-that-are-refused)
- [If the import stops or some entries fail](#if-the-import-stops-or-some-entries-fail)
- [What the app does with your passwords](#what-the-app-does-with-your-passwords)
- [Not in this version (planned)](#not-in-this-version-planned)

## Before you start

- You need an account in the app, and your vault must be **unlocked**. A locked vault shows "Unlock your vault to
  import passwords." and the file picker stays disabled.
- Supported files: the password export of **Firefox** and the password export of **Chrome**, as they come out of the
  browser. The app recognises them by their first line (the header). Files from other password managers are refused
  in this version.
- Use a computer you trust, and plan to finish in one sitting: export, import, then delete the file straight away.

## Read this first: the CSV file holds your passwords in clear text

The file a browser exports is **not encrypted**. Anyone who can open it can read every password in it. Mozilla's own
help page says so, and asks you not to upload, email or share it, and to delete it when you are finished.[1]

While the file exists:

- **Never send it by e-mail**, chat or messaging app, not even to yourself.
- **Never store it in cloud storage**: not in a Dropbox, Google Drive, OneDrive or iCloud folder, and not in a folder
  that such a tool synchronises. A synchronised copy can survive on the provider's servers and in its version
  history after you delete your local file.
- Do not put it on a USB stick or a shared network folder.
- Save it in a local folder that is **not** synchronised (for example a folder you create for this, on the same
  computer), and delete it as soon as the import is done — see [Step 3](#step-3-delete-the-csv-file).

The app itself never uploads this file: it reads it inside your browser tab. See
[What the app does with your passwords](#what-the-app-does-with-your-passwords).

## Step 1a: export from Firefox

Menu names below are the ones of current Firefox releases in English.

1. Open Firefox and click the menu button (three horizontal lines, top right).
2. Click **Passwords**.[4] The `about:logins` page opens in a new tab.[1] You can also type `about:logins` in the
   address bar.
3. Click the **⋯** menu icon in the top-right corner of that page.[1]
4. Click **Export Passwords…**.[2]
5. A dialog explains that the passwords are saved as readable text. Click **Continue with export**.[2]
6. Firefox may ask for your Primary Password, if you set one, or for your computer's login password.[1]
7. Choose where to save the file and click **Save**. Firefox proposes the name `passwords.csv`.[2] Pick a local
   folder that is not synchronised to the cloud.

## Step 1b: export from Chrome

Menu names below are the ones of current Chrome releases in English.

1. Open Chrome and click **More** (three vertical dots, top right).
2. Click **Passwords and autofill**, then **Google Password Manager**.[3]
3. On the left, click **Settings**.[3]
4. Next to **Export passwords**, click **Download file**.[3]
5. Chrome may ask for your computer's login password before it writes the file.
6. Choose where to save the file and click **Save**. Pick a local folder that is not synchronised to the cloud.

If some of your Chrome passwords carry a note, the note is in the file too. The app keeps it, encrypted — see
[Not in this version (planned)](#not-in-this-version-planned).

## Step 2: import the file into the app

1. In the app, click your user name in the header to open the user menu, then click **Settings**.
2. Click **Import passwords from Firefox or Chrome**. The **Import passwords** screen opens.
3. **1. Choose the file** — click the field **CSV file exported from Firefox or Chrome** and pick the file you
   exported. The app reads it and then shows "Checking your vault for duplicates…".
4. **2. Check and confirm** — nothing is saved yet. Check the summary:

   | Line | Meaning |
   |---|---|
   | **Format** | "Firefox export" or "Chrome export": the browser the file comes from. |
   | **Entries in the file** | Every login row found in the file. |
   | **New** | Rows that will be imported. |
   | **Duplicates** | Rows already in your vault, or repeated in the file. Skipped unless you choose otherwise (see [Duplicates](#duplicates)). |
   | **Invalid rows** | Rows that cannot be imported (see [Rows and files that are refused](#rows-and-files-that-are-refused)). Open "… invalid rows skipped" to see the row numbers and reasons. |

   Below the summary, a table lists each row with its **Row** number, **Name**, **Username**, **URI** and
   **Status** (for example "New" or "Already in your vault (skipped)"). **Passwords and notes are never shown.**
5. Choose the options:
   - **Destination folder** — where the new entries go. The default is **Vault root (no folder)**. Create the
     folder first on the Folders page if you want a new one. The import sets no tags.
   - **Import duplicates too** — only shown when there are duplicates. Leave it unticked to skip them.
6. Click **Import N entries** (N is the number that will be created). **Cancel** goes back without importing
   anything.
7. **3. Importing** — a progress bar and a counter ("12 of 40 imported.") follow the import. Keep the tab open and
   stay on this screen. **Stop the import** stops it after the entries already in progress; what was imported stays
   imported.
8. The report opens: **Import finished** (or **Import stopped**). It shows how many entries were imported and the
   destination folder, then any failed entries, the duplicates and invalid rows that were skipped, and how many
   notes were stored.
9. Click **Go to the vault** to see the new entries, or **Import another file**.
10. The report ends with **Delete the CSV file now.** Do it now: [Step 3](#step-3-delete-the-csv-file).

The name of each new entry comes from the file:

- **Chrome:** the `name` column. If it is empty, the web site's host name is used, without a leading `www.`.
- **Firefox:** the file has no name column, so the name is always the host name, for example `shop.example.test`
  for `https://www.shop.example.test/login`.
- If the address has no host name (an Android app address, for example), the raw address is used. If that is empty
  too, the username, and last `Imported login <row number>`.

## Step 3: delete the CSV file

The import does not touch the file on your disk. It still holds every password in clear text.

1. **Delete the file**, then **empty the trash** (Recycle Bin on Windows, Bin on macOS and Linux). A file in the
   trash is not deleted.
2. If you saved it, even for a moment, in a synchronised or cloud folder, delete it there too, then check the
   service's "deleted files" or version history and remove it from there.
3. Check your **Downloads** folder: if the browser saved a second copy there, delete it as well.

A note on "secure delete" tools: deleting a file normally leaves its content on the disk until the space is reused.
Overwriting tools such as `shred` on Linux are not a reliable fix on today's computers: they assume the disk
overwrites data in place, and many file systems and all common SSDs do not.[5] What protects the leftovers is full
disk encryption (BitLocker, FileVault, or LUKS on Linux), turned on **before** you export. If your disk is not
encrypted, consider turning encryption on.

## Limits

Set by [ADR-014 §2](../../architecture/adr/ADR-014-bulk-import-browser-csv.md#2-limits-and-validation). The whole file
is refused when it goes over a file limit. A row that goes over a field limit is skipped and listed as invalid.

| What | Limit | Over the limit |
|---|---|---|
| File size | 5 MiB | File refused, nothing imported |
| Entries (rows after the header) | 5,000 per import | File refused, nothing imported — split the export or remove rows |
| Name | 255 characters | Cut to 255 characters, the row is still imported (the preview says how many names were shortened) |
| Username | 255 characters | Row skipped |
| Web address (URL) | 2,048 characters | Row skipped |
| Password | 4,096 characters | Row skipped |
| Chrome note | 10,000 characters | Row skipped |
| Password empty | — | Row skipped |

## Duplicates

Set by [ADR-014 §4](../../architecture/adr/ADR-014-bulk-import-browser-csv.md#4-duplicates).

**When two logins are "the same":** the app compares the **site** and the **username**.

- The site is the start of the address: scheme, host name and port. `https://shop.example.test/login` and
  `https://shop.example.test/account` are the same site. `http://` and `https://` are different sites, and so are
  two different host names (`shop.example.test` and `www.shop.example.test`).
- The username is compared without regard to upper or lower case: `User-A` and `user-a` match.
- If the address is not a web address, the whole address text is compared.
- If a row has neither address nor username, its name is compared too.

**What the app checks:** each row against the entries already in your vault, and against the earlier rows of the
same file. The password is not compared: a login with the same site and username but another password is still a
duplicate.

**What happens:**

- By default, duplicates are **skipped**. The report lists them by row number, name and username ("… duplicates
  skipped").
- Tick **Import duplicates too** to import them as extra entries.
- **An existing entry is never changed or overwritten**, whatever you choose. If the file has a newer password for a
  login you already have, the import does not update it: update that entry by hand, or tick **Import duplicates
  too** and delete the old entry afterwards.

**Vaults with more than 5,000 entries:** the app then cannot read the whole vault to compare, and the preview says
so. Duplicates inside the file are still found, but not those against your vault. The **Import** button stays
disabled until you tick **Import without checking for duplicates in my vault**. Ticking it can create entries you
already have.

## Rows and files that are refused

**The whole file is refused** — nothing is imported, and the message under the file field says why. Messages name a
line number or a limit, never a value from your file.

| Message starts with | What to do |
|---|---|
| "This file is not a Firefox or Chrome password export." | Export again from Firefox or Chrome. Do not open and save the file in a spreadsheet first: it can change the header. |
| "The file is too large." / "The file has more than 5,000 entries." | Split the export, or remove entries you do not need, then import each part. |
| "The file is not valid UTF-8 text." | Export the file again from the browser, without editing it. |
| "Line N: a quoted field is never closed." / "Line N: a double quote is misplaced." | The file is damaged or was edited by hand. Export it again. |
| "The header has the column … more than once." | Export the file again, without editing it. |
| "Your vault could not be read to check for duplicates." | A network or session problem. Click **Try again**. |

**A single row is skipped** — the rest of the file is imported. The preview and the report list each skipped row,
for example "row 17: password empty" or "row 9: expected 5 columns, found 4". Fix the login in the browser, or add
it to the app by hand.

## If the import stops or some entries fail

**Failed entries.** If the server does not accept an entry, the import goes on with the others. The report lists
each failed entry by row and name, with the server's answer (for example "server answered 503" or "no answer from
the server"). Click **Retry the N failed entries**: retrying is safe, because an entry that already reached the
server is not created twice.

**Leaving the screen, locking, or auto-lock.** The import runs only while the import screen stays open and the vault
stays unlocked. If you click **Stop the import**, lock the vault, leave the screen, or the vault locks itself after
inactivity, no new entry starts. The entries already imported stay in your vault. After **Stop the import**, the
report says how many were imported. After a lock or leaving the screen, the vault shows "Your last import stopped
before the end…" with the count, a link **Open the import screen**, and **Dismiss**.

The file is no longer in memory, so to finish: **run the import again with the same file** — entries already in
your vault are skipped as duplicates. (With more than 5,000 entries in your vault that check is not available; see
[Duplicates](#duplicates).) Delete the file after that second run.

## What the app does with your passwords

- The file is read **inside your browser tab**. The file itself, its rows and the clear-text passwords are never
  sent to the server, and never saved in the browser's storage.
- Each password — and each Chrome note — is **encrypted in your browser** with your vault key before it is sent, as
  when you create an entry by hand. The server receives the entry's name, username, address and folder, plus the
  encrypted password, exactly as for a manual entry.
- The preview and the report never show a password or a note.
- When the import ends, or you cancel, lock or leave the screen, the app drops the rows from memory.

The technical rules are in [ADR-014 §5](../../architecture/adr/ADR-014-bulk-import-browser-csv.md#5-security-rules-all-required).

## Not in this version (planned)

- **Seeing imported Chrome notes.** Notes are stored encrypted with their entry, but the app does not show them yet.
  The report says "… notes were stored encrypted … Notes will be visible in a later version." Display and editing
  are planned in ADR-016 (card `t_5fde00fc`, not started). Do not delete your notes in Chrome until you can see them
  in the app.
- **Other password managers, and other column layouts.** Only the Firefox and Chrome exports are recognised
  ([ADR-014, rejected alternatives](../../architecture/adr/ADR-014-bulk-import-browser-csv.md#rejected-alternatives)).
- **Exporting from the app** — planned for Phase 4 ([PROJECT_BRIEF.md](../../PROJECT_BRIEF.md)).
- **Setting tags during the import** — not offered; add tags afterwards.

## Sources

[1] <https://support.mozilla.org/en-US/kb/export-login-data-firefox> — Mozilla Support, "Export login data from Firefox"

[2] <https://github.com/mozilla-firefox/firefox/blob/main/browser/locales/en-US/browser/aboutLogins.ftl> — Firefox
source, about:logins English strings

[3] <https://support.google.com/chrome/answer/95606> — Google Chrome Help, "Manage passwords in Chrome"

[4] <https://github.com/mozilla-firefox/firefox/blob/main/browser/locales/en-US/browser/appmenu.ftl> — Firefox
source, application menu English strings

[5] <https://www.gnu.org/software/coreutils/manual/html_node/shred-invocation.html> — GNU coreutils manual, "shred
invocation"

Menu names for Firefox and Chrome come from the pages above, read on 2027-01-02. Browsers rename menus from time to
time: if a name differs on your screen, follow the vendor's current help page.

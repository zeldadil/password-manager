# Entries

Status: **Implemented** on `master`. Part of the [user guide](README.md).

An entry holds one login: where it is for, the username and the password. The app calls an entry a **resource**
on its screens ("New resource", "Edit resource").

- [Create an entry](#create-an-entry)
- [View and copy an entry](#view-and-copy-an-entry)
- [Edit an entry](#edit-an-entry)
- [Delete an entry](#delete-an-entry)
- [Search the vault](#search-the-vault)
- [Messages](#messages)

## Create an entry

1. Open **Vault**, then click **New resource**.
2. Fill in the fields:
   - **Name** (required): how you recognise the entry, for example `Team Wiki`.
   - **Username**: the login name on that site.
   - **URI**: the address of the site, for example `https://wiki.example.test`.
   - **Password** (required): type it, or click **Generate password** to make one. **Show password** shows what you
     typed.
   - **Description**: any note.
   - **Resource type**: **Username, password, URI** or **Password and description**. In this version the type is a
     label only: both show the same fields.
   - **Folder**: **No folder**, or one of your folders. Subfolders appear as `Personal / Banking`.
   - **Tags**: tick the tags to put on the entry. Without tags, the form says "No tags yet. Create tags on the Tags
     page."
3. Click **Create resource**. **Cancel** goes back without saving.

**Generate password** opens the generator inside the form. Choose the options, then click **Fill form**: the
generated value goes into the **Password** field. See [Password generator](generator.md) for the options.

![The New resource form with the generator open. The generated password is hidden by a grey box.](images/entry-new-generator.png)

The password is encrypted in your browser before it is sent. The other fields (name, username, URI, description)
are stored as you type them, readable by the server. Do not put a secret in them: see
[Security](security.md#what-the-server-can-and-cannot-read).

## View and copy an entry

In the vault list, click **View** on the row of an entry. A window shows its details.

![The details window of the entry Example Mail, with the copy buttons and the hidden password](images/entry-detail.png)

- **Copy username**, **Copy URI**: copy the value. The window confirms "Username copied." or "URI copied."
- **Copy password**: copies the password without showing it. The window confirms "Password copied."
- **Reveal password**: shows the password. **Hide password** hides it again.
- **Created** and **Last updated**: when the entry was made and last changed.
- **Close** closes the window. **Delete** deletes the entry: see [Delete an entry](#delete-an-entry).

The app does not empty your clipboard for you. After you paste a password, copy something else if other people use
this computer.

## Edit an entry

Click **Edit** on the row of an entry. The **Edit resource** page opens, filled in.

![The Edit resource page of Example Mail, with the empty New password field and its hint](images/entry-edit.png)

- The current password is never shown here. The field is called **New password**, and its hint says "Leave empty
  to keep the current password."
- To change the password, type a new one or click **Generate password**.
- Click **Save changes**. **Cancel** goes back without saving.

The vault list shows your change at once, before the server answers. If the server refuses it, the list goes back
to the old values and a message says why (see [Messages](#messages)).

## Delete an entry

1. Click **Delete**, in the details window or on the **Edit resource** page.
2. A box asks "Delete “Example Mail”?" and says: "The entry “Example Mail” and its password will be removed from your
   vault. You cannot undo this from the web app."
3. Click **Delete** to confirm (the button shows **Deleting…**), or **Cancel**. **Cancel** is selected first, so
   pressing Enter by mistake does not delete anything.

![The delete confirmation for Example Mail](images/entry-delete-confirm.png)

The vault then says "“Example Mail” was deleted."

There is no trash bin in this version. A deleted entry comes back only if your operator restores a backup, and that
also undoes everything else done since: see [Backups](backups.md).

## Search the vault

Type in the search box of the top bar: "Search by name, username, or URI". The list follows as you type. The line
above the list says how many entries match, for example "1 resource matching “bank”". Click the **×** in the box, or
**Clear**, to show every entry again.

![A search for bank, with one matching entry](images/vault-search.png)

The search looks at the name, the username and the URI. It does not look at passwords or descriptions.

## Messages

| Message | What it means |
|---|---|
| "Enter a name." | The **Name** field is empty. |
| "Enter a password, or generate one." | A new entry needs a password. |
| "Unlock your vault to save a password." | The vault is locked. Unlock, then try again. |
| "The save could not be confirmed. Try again; retrying is safe." | The network dropped during the save. Retrying does not create a duplicate. |
| "The server rejected these values. Check the fields and try again." | A field was refused by the server. |
| "This resource no longer exists." | The entry was deleted elsewhere (another tab or device). |
| "Could not save the resource. Try again." | Another error. |
| "Could not delete “Example Mail”. Nothing was deleted. Try again." | The delete failed. The entry is still there. |
| "The deletion of “Example Mail” could not be confirmed. Check your connection and try again." | The network dropped during the delete. Check the list, then try again. |
| "“Example Mail” no longer exists. It may have been deleted elsewhere." | Someone or something already deleted it. |
| "Could not copy to the clipboard." | The browser refused the copy. Try again, or use another browser. |

## Not in this version (planned)

- Filling logins into web pages from the browser: the Firefox extension is planned, only a scaffold exists.
- Sharing entries with other users, groups and one-time codes (TOTP): planned for Phase 4
  ([project brief](../../PROJECT_BRIEF.md)).

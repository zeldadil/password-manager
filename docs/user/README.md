# User guide

This guide explains how to use the Password Manager web app, one task per page. It is written for users, not
developers. Card: `t_d09c94a9`.

Every name, address and value in these pages and in their screenshots is invented. The screenshots come from the web
app of `master` at `152641f`, run on a throw-away test instance with a synthetic account (`user-a@example.test`).
Generated passwords are hidden behind a grey box in the screenshots.

## Pages

| Page | What it covers |
|---|---|
| [Getting started](getting-started.md) | Open the app, accept the certificate, create your account, sign in, find your way around. |
| [Lock, unlock and automatic lock](lock-and-unlock.md) | Lock the vault, unlock it, the automatic lock, sign out, change your master password. |
| [Entries](entries.md) | Create, view, copy, edit, delete and search the entries of your vault. |
| [Folders](folders.md) | Create, rename, move and delete folders, and put entries in them. |
| [Tags](tags.md) | Create tags, put them on entries, filter the vault by tag. |
| [Password generator](generator.md) | Generate passwords and passphrases, on their own or in an entry. |
| [Import your passwords from Firefox or Chrome](import-passwords.md) | Move the logins saved in a browser into your vault. |
| [Backups](backups.md) | What the server's backups protect, what a restore means for you. |
| [Security: what you need to know](security.md) | Your master password, the automatic lock, the certificate warning, backups. |

If you run the server yourself, the operator side (Docker, certificate, backups) is in the
[setup guide, §9](../development/setup.md#9-run-the-app-with-docker-lan).

## Words used in this guide

- **Vault:** everything you store in the app. The passwords in it are encrypted in your browser before they reach
  the server. The other fields are not: see [Security](security.md#what-the-server-can-and-cannot-read).
- **Entry:** one saved login: a name, a username, an address (URI), a password and a description. The app calls
  an entry a **resource** on its screens ("New resource", "Edit resource").
- **Master password:** the password that opens your vault. Nobody can reset it for you: see
  [Security](security.md#your-master-password-cannot-be-recovered).
- **Lock:** the app forgets your keys, and you type your master password again to continue.
- **Operator:** the person who runs the server for you (it may be you).

## Status of what is described

Everything in these pages is **Implemented** on `master` unless a section says **Planned**. Where a page has planned
items, they are listed at its end, under "Not in this version (planned)".

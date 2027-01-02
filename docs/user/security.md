# Security: what you need to know

Status: **Implemented** on `master` unless a line says otherwise. Part of the [user guide](README.md).

This page explains, without technical detail, the few things that keep your vault safe and the few that can lose
it. The technical decisions behind it are in [SEC-001](../../architecture/adr/SEC-001-threat-model.md),
[ADR-007](../../architecture/adr/ADR-007-vault-key-client-availability.md),
[ADR-012](../../architecture/adr/ADR-012-docker-deployment.md) and
[ADR-015](../../architecture/adr/ADR-015-operator-backup-restore.md).

- [Your master password cannot be recovered](#your-master-password-cannot-be-recovered)
- [What the server can and cannot read](#what-the-server-can-and-cannot-read)
- [The automatic lock](#the-automatic-lock)
- [The certificate warning on your network](#the-certificate-warning-on-your-network)
- [Backups](#backups)
- [Good habits](#good-habits)
- [Report a security problem](#report-a-security-problem)

## Your master password cannot be recovered

Your master password never leaves your browser. Your browser turns it into the keys that open your vault. The server
receives neither the master password nor those keys.

The consequence is simple, and the app shows it when you create your account: "Your master password cannot be reset
or recovered. If you lose it, your vault becomes permanently unreadable: nobody, not even the server administrator,
can decrypt it, and this version has no account recovery. Keep it somewhere safe."

- **Write it down** and keep the paper somewhere safe, away from the computer: a locked drawer, a safe.
- **Do not use it anywhere else.** If another site leaks it, your vault is at risk.
- **Make it long.** A passphrase of six random words or more is a good choice: the
  [generator](generator.md#passphrase) can make one.
- **Nobody will ask you for it.** Not your operator, not a support person, not an e-mail. Type it only into the
  app's **Login**, **Unlock** and **Change master password** pages.
- If you think someone knows it, [change it](lock-and-unlock.md#change-your-master-password) at once and tell your
  operator (see [Backups](#backups)).

## What the server can and cannot read

| The server **cannot** read | The server **can** read |
|---|---|
| Your master password (it never receives it). | Your e-mail address and username. |
| The passwords of your entries (your browser encrypts them first). | The name, username, URI and description of each entry. |
| The key that opens your vault (it stays in your browser's memory). | The names of your folders and tags, and which entries carry them. |

So: **keep secrets in the password field only.** Do not write a PIN, a recovery code or a second password in the
description or the name of an entry. That text is readable by whoever runs or takes the server.

## The automatic lock

When the vault locks, the app forgets your keys, and only your master password brings them back.

- The server locks your session **15 minutes after you unlock, or after your last click on Extend session**, by
  default. Using the vault in the meantime does not restart the 15 minutes. Your operator can change this delay
  for everyone.
- With the default delay, a banner warns you one minute before the session ends: "Your session will lock in
  m:ss". Click **Extend session** to go on. With a delay other than the default, the banner does not follow the
  delay and may not warn you in time.
- Reloading the page or closing the tab locks too: your keys live only in the tab's memory, never on the disk.
- After five wrong master passwords in a row, the app waits 15 minutes before it accepts another try.

The automatic lock is a safety net, not a replacement for the **Lock** button. Lock the vault each time you leave
the computer. Details: [Lock, unlock and automatic lock](lock-and-unlock.md).

## The certificate warning on your network

On a home or office network, the server usually makes its own certificate, signed by its own small certificate
authority. Your browser does not know that authority, so the first visit shows a warning page instead of the app.

Your operator chooses one of two ways to deal with it:

- **You accept the warning once.** Check that the address bar shows **exactly** the address your operator gave you
  (for example `https://192.0.2.10:8443`). Then click "Advanced", then "Proceed" or "Accept the risk" (the words
  depend on the browser). Each browser on each computer asks once. The connection is still encrypted.
- **You install the server's root certificate.** Then no warning appears. Install only a certificate that your
  operator gave you directly, and compare its fingerprint with the one your operator reads to you. A root
  certificate lets whoever holds its key create a certificate for **any** website that your computer will then
  trust, not only this one.

If your operator set up a certificate that your browser already trusts, no warning appears at all.

**When the warning comes back.** It is expected after your operator rebuilt or moved the server and told you so.
If the warning comes back **without** such news, stop: do not accept it and do not type your master password. Ask
your operator first. A new warning can also mean that someone on the network is trying to impersonate the server.

The app is served over `https://` only. An address starting with `http://` does not open it.

## Backups

Your operator backs up the whole server. Each backup is encrypted with a key kept off the server. See
[Backups](backups.md). Three things matter for you:

- **A restore loses everything since the backup,** including a change of master password: your old master password
  works again. Change it again after a restore if you had changed it for a reason.
- **Everyone must unlock again** after a restore.
- **Old backups keep your old master password working** for whoever has them and the backup key. If you change your
  master password because it leaked, ask your operator to delete the backups taken before the change, once a new
  one exists.

Exporting your own vault from the app is **Planned** (Phase 4).

## Good habits

- Keep your browser and your computer up to date.
- Lock the vault when you leave the computer. Sign out on a computer that is not yours, and close the tab.
- The app does not empty your clipboard after **Copy password**. On a shared computer, copy something else after
  you paste a password.
- Use the [generator](generator.md) for every new password, and a different password for each site.
- The file a browser exports for the [import](import-passwords.md) holds your passwords in clear text. Delete it
  right after the import.

## Report a security problem

Tell your operator. For a problem in the software itself, follow the disclosure policy in
[SECURITY.md](../../SECURITY.md).

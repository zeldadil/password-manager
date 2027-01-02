# Backups

Status: **Implemented** on `master` for the operator backup (ADR-015, `t_41f1c1ec`, PR #288). The export of your own
vault from the app is **Planned** (Phase 4). Part of the [user guide](README.md).

This page is for users. It says what the server's backups protect, and what a restore changes for you. The
operator's commands are in the [setup guide, §9.11](../development/setup.md#911-back-up-and-restore).

- [Who makes the backups](#who-makes-the-backups)
- [What a backup holds](#what-a-backup-holds)
- [What a restore means for you](#what-a-restore-means-for-you)
- [If you change your master password](#if-you-change-your-master-password)
- [The certificate after a server rebuild](#the-certificate-after-a-server-rebuild)
- [Not in this version (planned)](#not-in-this-version-planned)

## Who makes the backups

Your operator, on the server. The app has no backup button for users. The operator runs one command, usually once a
day from a schedule, and keeps the last 7 daily and 4 weekly backups by default.

Ask your operator whether backups run, how often, and where they are kept. A backup on the same disk as the server
does not survive the loss of that disk.

## What a backup holds

One backup holds the whole server database at one moment: every account and every vault, yours included.

- Your passwords are in it as they are on the server: encrypted by your browser with your keys. The backup does not
  hold your master password, and the operator cannot read your passwords from it.
- The other fields of your entries, your folder and tag names and your e-mail address are in it too. On the server
  these are readable (see [Security](security.md#what-the-server-can-and-cannot-read)), so each backup file is
  encrypted once more, with a key that the operator keeps **off** the server. Someone who steals the server cannot
  open the backups with what is on it.

## What a restore means for you

A restore puts the whole database back to the moment of the backup. Your operator must tell you when it happens.
After a restore:

- **Everything done since the backup is gone:** new entries, changes, deletions, new accounts.
- **Master password changes since the backup are gone too.** If you changed your master password after the backup,
  your **old** master password works again, and the new one is refused. Unlock with the old one, then
  [change it again](lock-and-unlock.md#change-your-master-password), above all if you had changed it because someone
  might know the old one.
- **Everyone must unlock again.** A restore ends every session, on every device.
- An entry you deleted before the backup does not come back. An entry you deleted after the backup comes back.

Add again what you created or changed since the backup. If you no longer have it, it is lost: the app keeps no
other copy.

## If you change your master password

Your old backups are not changed when you change your master password. Each backup taken before the change still
opens with the **old** master password, for someone who has that backup **and** the operator's backup key.

So, if you change your master password because it leaked, also tell your operator. Once a new backup has been made
and checked, the operator can delete the backups taken before your change. The automatic copy the server takes
before an update is kept for 7 days at most, for the same reason.

## The certificate after a server rebuild

By default, backups do not include the certificate that the server made for your network. If the server is rebuilt
after a loss, it makes a new certificate, and your browser shows the certificate warning again, once. This is
expected after a rebuild that your operator announced. If nobody announced anything, ask your operator before you
accept: see [Security](security.md#the-certificate-warning-on-your-network).

## Not in this version (planned)

- **Export your own vault** from the app, to keep your own copy or to move to another tool: planned for Phase 4
  (SEC-001 Crypto Decision 8, ADR-015 §11).
- **A backup option that also keeps the server's certificate authority**, so that a rebuilt server shows no new
  warning: designed in ADR-015 §12 (Proposed), not implemented yet. The operator guide will describe it when it ships
  (card `t_f589cce8`).

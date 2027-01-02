# Lock, unlock and automatic lock

Status: **Implemented** on `master`. Part of the [user guide](README.md).

When the vault is locked, the app forgets the keys that open your entries. You type your master password to get
them back. This page also covers signing out and changing your master password.

- [Lock the vault](#lock-the-vault)
- [Unlock the vault](#unlock-the-vault)
- [The automatic lock](#the-automatic-lock)
- [Sign out](#sign-out)
- [Change your master password](#change-your-master-password)
- [Messages](#messages)

## Lock the vault

Click **Lock** in the top bar. The **Unlock** page opens at once. Lock the vault each time you leave your computer,
even for a short time.

## Unlock the vault

The **Unlock** page says "Vault locked — enter master password to unlock".

1. Type your **Email** and your **Master password**.
2. Click **Unlock**. The button shows **Unlocking...** for a few seconds while your browser derives your keys.

![The Unlock page](images/unlock.png)

You return to your vault. After five wrong master passwords in a row, the page says "Too many failed attempts.
Please try again later." and counts down 15 minutes ("Try again in m:ss").

## The automatic lock

The app locks your session by itself:

- **15 minutes after you unlock, or after your last click on Extend session**, by default. This happens whatever
  you do in the meantime: opening the vault, saving, searching or revealing a password does **not** restart the
  15 minutes. Only unlocking again or **Extend session** does. Your operator can set another delay.
- **When you reload the page or close the tab.** Your keys live only in the memory of the tab.

With the default delay, a banner appears above the page one minute before the session ends: "Your session will
lock in m:ss". Click **Extend session** to keep working for another 15 minutes. The button shows **Extending…**,
then **Session extended**.

If your operator has set a delay other than 15 minutes, do not count on the banner: it still counts down from
15 minutes, so it can appear after the session has already ended. Your next action then takes you to the **Login**
page. Ask your operator which delay applies.

![The banner Your session will lock in 0:58, with the Extend session button, above the vault](images/auto-lock-banner.png)

*For this screenshot, the session of the test instance was shortened so that the banner appears at once.*

If the session has ended, your next action takes you to the **Login** page. Sign in again with your master password.
Nothing you saved is lost. A form you had not saved yet is lost.

## Sign out

Open the **Account** menu (top right) and click **Sign out**. The app ends your session on the server, forgets your
keys and opens the **Login** page.

**Lock** or **Sign out**? In this version they do the same thing: both end your session on the server and remove
your keys from the tab. Only the page you land on differs: **Unlock** after **Lock**, **Login** after **Sign out**.
Either way, you type your e-mail address and your master password to continue.

## Change your master password

1. Open **Settings**, then **Change master password**.
2. Read the sentence at the top: "After the change you will be signed out on every device and must unlock again with
   the new master password."
3. Fill in **Current master password**, **New master password** and **Confirm new master password**.
4. Click **Change master password**. The button shows **Deriving keys...**, then **Changing...**.

![The Change master password page](images/change-password.png)

When it is done, the **Unlock** page says "Master password changed. Unlock with your new master password." Every
other browser where you were signed in must unlock again too.

Your entries are not encrypted again: the app re-wraps the key that opens them with your new master password. This
is quick, and the entries stay as they are.

**If you change it because someone may know your old master password,** also tell your operator. Backups taken
before the change can still be opened with the old master password, by someone who also has the backup key. Your
operator can delete those backups once a new one exists. See [Backups](backups.md#if-you-change-your-master-password).

### What can go wrong

| Message | What to do |
|---|---|
| "The new master passwords do not match." | Type the new master password twice, the same way. |
| "The current master password is incorrect." | Type your current master password again. After 3 wrong tries, the app locks the vault: "Too many incorrect current master passwords. The vault was locked: unlock again to continue." |
| "To change your master password, lock the vault and unlock it again first." | Click **Lock**, unlock, then try again. |
| "The master password could not be changed. Please try again." | Try again later. Your master password has not changed. |
| "Unknown outcome: unlock with your new master password; if it is refused, use the old one." | The app could not tell whether the change went through (for example, the network dropped). Unlock with the new one first. |

## Messages

| Message | What it means |
|---|---|
| "Invalid email or master password." | The e-mail address or the master password is wrong. |
| "Too many failed attempts. Please try again later." | Five wrong master passwords in a row. Wait 15 minutes. |
| "Too many attempts. Please wait a minute and try again." | Too many attempts from your network in a short time. |
| "Network error — please try again." | The server cannot be reached. Click **Retry**. |
| "Unlock failed. Please try again." | Another error. Try again, then ask your operator. |

# Getting started

Status: **Implemented** on `master`. Part of the [user guide](README.md).

This page takes you from the address your operator gave you to an open, empty vault.

- [1. Open the app](#1-open-the-app)
- [2. Create your account](#2-create-your-account)
- [3. Sign in](#3-sign-in)
- [4. Find your way around](#4-find-your-way-around)
- [If something goes wrong](#if-something-goes-wrong)

## 1. Open the app

Your operator gives you an address such as `https://192.0.2.10:8443`. Open it in a current Firefox or Chrome. The
app opens on the **Login** page.

**The first visit shows a certificate warning.** On a home or office network, the server usually uses a certificate
that it made itself, and your browser does not know it yet. Before you accept, read
[Security: the certificate warning](security.md#the-certificate-warning-on-your-network). In short: accept it only
for the exact address your operator gave you, and ask your operator if the warning comes back later.

Use the address exactly as you received it. The certificate holds only that address, so another name for the same
server (`localhost`, for example) does not work.

## 2. Create your account

1. On the **Login** page, click **Create an account**.
2. Fill in **Email**, **Username**, **Master password** and **Confirm master password**.
3. Read the box under the master password. It says: "Your master password cannot be reset or recovered. If you
   lose it, your vault becomes permanently unreadable: nobody, not even the server administrator, can decrypt it,
   and this version has no account recovery. Keep it somewhere safe."
4. Tick **I understand that my master password cannot be recovered**. The button stays unusable until you do.
5. Click **Create account**.

![The Create account page, filled in with a synthetic account, the warning box and the ticked check box](images/register.png)

The button then shows **Deriving key...** and the page says "Deriving your encryption key… This can take a few
seconds." Your browser turns your master password into your keys. This is slow on purpose: it makes guessing your
master password slow too. Your master password itself never leaves your browser.

When it is done, the app opens the **Login** page with the message "Account created. Sign in to unlock your vault."

**Choose your master password with care.** It is the only key to your vault. A long passphrase of several random
words is easy to type and hard to guess: the [password generator](generator.md) can make one. Write it down and keep
it somewhere safe, away from the computer.

Registration may be closed. Operators usually close it once every account exists. You then see "Registration is
closed on this instance. Ask the administrator."

## 3. Sign in

1. On the **Login** page, type your **Email** and your **Master password**.
2. Click **Sign in**. The button shows **Signing in...** while your browser derives your keys.

![The Login page after registration, with the message Account created. Sign in to unlock your vault.](images/login.png)

The **Vault** page opens. A new vault says "No resources yet."

![An empty vault after the first sign-in](images/vault-empty.png)

You stay signed in only in this browser tab, and only in its memory:

- **Reloading the page or closing the tab signs you out.** You then sign in again.
- The app locks itself 15 minutes after you unlock, by default, even while you use it. See
  [Lock, unlock and automatic lock](lock-and-unlock.md).

## 4. Find your way around

![The vault with five synthetic entries, the side bar with folders and tags, and the top bar](images/vault.png)

**Side bar (left):**

- **Vault**: the list of your entries. See [Entries](entries.md).
- **Folders**: create and organise folders. See [Folders](folders.md).
- **Tags**: create tags and put them on entries. See [Tags](tags.md).
- **Generator**: make a password or a passphrase. See [Password generator](generator.md).
- **Settings**: **Change master password** and **Import passwords from Firefox or Chrome**.
- Under **FOLDERS**, your folder tree. Under **TAGS**, your tags: click one to show only the entries that carry it.

![The Settings page with its two links: Change master password and Import passwords from Firefox or Chrome](images/settings.png)

**Top bar:**

- The search box (on the Vault page): "Search by name, username, or URI".
- **Lock**: locks the vault straight away. See [Lock, unlock and automatic lock](lock-and-unlock.md).
- The sun or moon button: **Switch to light mode** or **Switch to dark mode**. Dark is the default.
- **Account**: a menu with **Settings** and **Sign out**.

On a narrow screen, the side bar is behind the **Navigation menu** button.

## If something goes wrong

| Message | What it means | What to do |
|---|---|---|
| "The master passwords do not match." | The two master password fields differ. | Type them again. |
| "An account with this email or username already exists." | The e-mail address or the username is taken. | Sign in instead, or pick another username. |
| "Registration is closed on this instance. Ask the administrator." | The operator closed registration. | Ask your operator. |
| "Too many attempts — wait a moment, then try again." | Too many registrations from your network in a short time. | Wait, then try again. The message may show how many seconds to wait. |
| "Invalid email or master password." | The e-mail address or the master password is wrong. | Check both. Watch the Caps Lock key. |
| "Too many failed attempts. Please try again later." | Five wrong master passwords in a row. | Wait for the countdown ("Try again in m:ss"), 15 minutes. |
| "Network error — please try again." | The app cannot reach the server. | Check your network, then click **Retry**. |

There is no "forgot my password" link, and there will not be one in this version: see
[Security](security.md#your-master-password-cannot-be-recovered).

## Not in this version (planned)

- Account recovery. This version has none, by design.
- The Firefox extension (capture and fill logins in web pages). Only a scaffold exists.

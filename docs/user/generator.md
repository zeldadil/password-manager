# Password generator

Status: **Implemented** on `master`. Part of the [user guide](README.md).

The generator makes random passwords and passphrases in your browser. It never sends them to the server and never
stores them: a value is saved only when you put it in an entry and save that entry.

- [Where to find it](#where-to-find-it)
- [Password](#password)
- [Passphrase](#passphrase)
- [Entropy: how strong is it?](#entropy-how-strong-is-it)
- [Messages](#messages)

## Where to find it

- **In an entry:** on the **New resource** or **Edit resource** page, click **Generate password** next to the
  password field. When you like the value, click **Fill form**: it goes into the password field. See
  [Entries](entries.md#create-an-entry).
- **On its own:** open **Generator** in the side bar. **Fill form** is greyed out there, because there is no form
  to fill. Select the value in the field and copy it yourself.

Both show the same panel, **Generate a password**. Click **Regenerate** for a new value with the same options.

## Password

Choose **Password** under **Type**.

- **Length**: from 8 to 128 characters, 20 by default. Type a number, or use the slider.
- **Character sets**: **Lowercase (a-z)**, **Uppercase (A-Z)**, **Digits (0-9)**, **Symbols (!@#…)**. All four are
  ticked by default. Keep at least one.

![The Generator page in Password mode, length 20, four character sets. The generated password is hidden by a grey box.](images/generator.png)

Some sites refuse symbols or long passwords. Untick **Symbols**, or shorten the length, and keep the entropy high
(see below).

## Passphrase

Choose **Passphrase** under **Type**. A passphrase is a series of random words. It is easier to read and to type,
for example for your master password.

- **Number of words**: from 3 to 20, 6 by default.
- **Separator**: **Hyphen (-)**, **Space**, **Period (.)** or **Underscore (_)**.

The words come from the EFF large wordlist (7,776 English words), as the panel says.

![The Generator page in Passphrase mode, six words, hyphen separator. The generated passphrase is hidden by a grey box.](images/generator-passphrase.png)

## Entropy: how strong is it?

Under the value, the panel shows the entropy, for example "Entropy: 131.1 bits — Very strong". The more bits, the
harder the value is to guess.

| Bits | Label |
|---|---|
| under 50 | Weak |
| 50 to under 75 | Fair |
| 75 to under 100 | Strong |
| 100 or more | Very strong |

With the defaults, a password of 20 characters shows 131.1 bits, and a passphrase of 6 words shows 77.5 bits.

The value is drawn with your browser's cryptographic random generator (`crypto.getRandomValues`).

## Messages

| Message | What to do |
|---|---|
| "Length must be a whole number between 8 and 128." | Type a length in that range. |
| "Select at least one character set." | Tick at least one of the four sets. |
| "Number of words must be a whole number between 3 and 20." | Type a number of words in that range. |

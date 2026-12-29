# Third-party notices — Web UI (`apps/web`)

## EFF Large Wordlist

- **Used in:** `src/generator/effLargeWordlist.ts` (passphrase mode of the password
  generator, FE-003f).
- **Source:** <https://www.eff.org/files/2016/07/18/eff_large_wordlist.txt>
  (sha256 of the downloaded file:
  `addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e`).
- **Author:** Joseph Bonneau, Electronic Frontier Foundation — <https://www.eff.org/dice>
- **License:** Creative Commons Attribution 3.0 United States (CC BY 3.0 US) —
  <https://creativecommons.org/licenses/by/3.0/us/>
- **Changes:** the dice-roll index column was removed and the 7,776 words were embedded
  as a TypeScript array, in the original order. No word was added, removed or altered.

The passphrase UI also credits the list next to the passphrase options.

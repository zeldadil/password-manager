/** Ambient type declaration for `argon2-browser` 1.18.0, which ships no types.
 *
 * Kept as a `.ts` script (no import/export) because the repository's .gitignore
 * excludes `*.d.ts`. Only the surface used by `client-derivation.ts` is typed; the
 * shape mirrors `node_modules/argon2-browser/lib/argon2.js` (`argon2Hash`).
 */

declare module 'argon2-browser' {
  export interface Argon2BrowserHashParams {
    pass: Uint8Array | string;
    salt: Uint8Array | string;
    time?: number;
    mem?: number;
    hashLen?: number;
    parallelism?: number;
    type?: number;
    secret?: Uint8Array;
    ad?: Uint8Array;
  }

  export interface Argon2BrowserHashResult {
    hash: Uint8Array;
    hashHex: string;
    encoded: string;
  }

  export const ArgonType: { readonly Argon2d: 0; readonly Argon2i: 1; readonly Argon2id: 2 };

  export function hash(params: Argon2BrowserHashParams): Promise<Argon2BrowserHashResult>;

  const argon2: {
    ArgonType: typeof ArgonType;
    hash: typeof hash;
  };
  export default argon2;
}

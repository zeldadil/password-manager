/**
 * tests/fixtures/browserCsv.ts — synthetic Firefox / Chrome password exports (ADR-014).
 *
 * SEC-001 AR-4: code only, no `.csv` dump. URLs and e-mails use the reserved `.test`
 * TLD, and every password or note that a test does not set itself is generated per run
 * (`test-secret-<random hex>`), never a human-chosen string.
 *
 * The builders write the header and the quoting of each browser's real export:
 * - Firefox: every field quoted, header
 *   `"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"`;
 * - Chrome: fields quoted only when needed, header `name,url,username,password,note`.
 *
 * Randomness comes from Web Crypto (`globalThis.crypto`), so the same builders run in
 * Node, jsdom and a Playwright page.
 */

/** `test-secret-<32 hex>`, fresh on every call. */
export function syntheticImportSecret(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return `test-secret-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** RFC 4180 quoting: always when `force`, otherwise only for `,` `"` CR LF. */
export function csvField(value: string, force = false): string {
  if (force || /[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export interface SyntheticChromeEntry {
  name?: string;
  url?: string;
  username?: string;
  /** Defaults to a fresh synthetic secret. Pass "" for an empty password. */
  password?: string;
  note?: string;
}

export interface SyntheticFirefoxEntry {
  url?: string;
  username?: string;
  /** Defaults to a fresh synthetic secret. Pass "" for an empty password. */
  password?: string;
  httpRealm?: string;
  formActionOrigin?: string;
}

export const CHROME_HEADER = "name,url,username,password,note";
export const FIREFOX_HEADER =
  '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"';

/** A Chrome export of `entries` (LF line ends, trailing line break, like the browser). */
export function chromeExportCsv(entries: SyntheticChromeEntry[], eol = "\n"): string {
  const lines = entries.map((e) =>
    [
      e.name ?? "",
      e.url ?? "",
      e.username ?? "",
      e.password ?? syntheticImportSecret(),
      e.note ?? "",
    ]
      .map((v) => csvField(v))
      .join(","),
  );
  return [CHROME_HEADER, ...lines].join(eol) + eol;
}

/** A Firefox export of `entries` (every field quoted; fixed synthetic guid/timestamps). */
export function firefoxExportCsv(entries: SyntheticFirefoxEntry[], eol = "\r\n"): string {
  const lines = entries.map((e, i) =>
    [
      e.url ?? "",
      e.username ?? "",
      e.password ?? syntheticImportSecret(),
      e.httpRealm ?? "",
      e.formActionOrigin ?? "",
      `{00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}}`,
      "1798761600000",
      "1798761600000",
      "1798761600000",
    ]
      .map((v) => csvField(v, true))
      .join(","),
  );
  return [FIREFOX_HEADER, ...lines].join(eol) + eol;
}

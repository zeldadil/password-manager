/**
 * ADR-015 archive names, recipients and retention (t_41f1c1ec). Pure
 * functions: no file system, no cryptography.
 *
 * Name (§3): pm-backup-<UTC timestamp>-<schema tag>.db.age
 *   timestamp  YYYYMMDDTHHMMSSZ (UTC, sortable as text)
 *   schema tag created_at of the last applied migration (schema-version.ts)
 * Next to it, `<name>.sha256` in `sha256sum` format. It detects corruption
 * only; origin is checked by the operator's off-host copy of the SHA-256
 * (`restore --expect-sha256`, §3).
 */

export const ARCHIVE_RE = /^pm-backup-(\d{8}T\d{6}Z)-(\d+)\.db\.age$/;
export const SHA256_SUFFIX = '.sha256';
export const DEFAULT_KEEP_DAILY = 7;
export const DEFAULT_KEEP_WEEKLY = 4;

/** `20270101T120000Z` for a UTC instant. */
export function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export function archiveName(date: Date, schemaTag: number | null): string {
  return `pm-backup-${utcStamp(date)}-${schemaTag ?? 0}.db.age`;
}

export interface ParsedArchive {
  name: string;
  stamp: string;
  schemaTag: number;
}

export function parseArchiveName(name: string): ParsedArchive | null {
  const m = ARCHIVE_RE.exec(name);
  if (!m) return null;
  const stamp = m[1]!;
  // Reject impossible dates (e.g. month 13): the stamp must round-trip.
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
  const t = Date.parse(iso);
  if (Number.isNaN(t) || utcStamp(new Date(t)) !== stamp) return null;
  return { name, stamp, schemaTag: Number(m[2]) };
}

/** ISO-8601 week key (`2026-W53`) of a `YYYYMMDD…` stamp, UTC. */
export function isoWeekKey(stamp: string): string {
  const d = new Date(Date.UTC(Number(stamp.slice(0, 4)), Number(stamp.slice(4, 6)) - 1, Number(stamp.slice(6, 8))));
  const day = d.getUTCDay() || 7; // Monday = 1 … Sunday = 7
  d.setUTCDate(d.getUTCDate() + 4 - day); // Thursday of this week decides the year
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/**
 * Retention (§4): keep the newest archive of each of the `keepDaily` most
 * recent days that have an archive, and the newest of each of the
 * `keepWeekly` most recent ISO weeks that have one. Counting days that HAVE an
 * archive (not calendar days) means a run of failed backups never ages the
 * last good one out. Only names matching ARCHIVE_RE are ever considered;
 * everything else in the directory is left alone. Returns the names to delete.
 */
export function selectArchivesToPrune(names: readonly string[], keepDaily: number, keepWeekly: number): string[] {
  const archives = names
    .map(parseArchiveName)
    .filter((a): a is ParsedArchive => a !== null)
    .sort((a, b) => (a.stamp === b.stamp ? b.name.localeCompare(a.name) : b.stamp.localeCompare(a.stamp)));
  const keep = new Set<string>();
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const a of archives) {
    const day = a.stamp.slice(0, 8);
    if (!days.has(day) && days.size < keepDaily) {
      days.add(day);
      keep.add(a.name);
    }
    const week = isoWeekKey(a.stamp);
    if (!weeks.has(week) && weeks.size < keepWeekly) {
      weeks.add(week);
      keep.add(a.name);
    }
  }
  return archives.filter((a) => !keep.has(a.name)).map((a) => a.name);
}

/** Parse a retention count from the environment (empty → default). */
export function parseKeep(raw: string | undefined, fallback: number, min: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > 10_000) {
    throw new Error(`${name} must be an integer between ${min} and 10000`);
  }
  return value;
}

/** age X25519 recipient: `age1` + 58 bech32 characters. */
const RECIPIENT_RE = /^age1[02-9ac-hj-np-z]{58}$/;

/**
 * Parse PM_BACKUP_RECIPIENT: one or more age public keys separated by commas
 * or white space. Error messages never repeat the value (a private key pasted
 * by mistake must not reach a log).
 */
export function parseRecipients(raw: string | undefined): string[] {
  const parts = (raw ?? '').split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) {
    throw new Error('PM_BACKUP_RECIPIENT is not set: put the age PUBLIC key(s) (age1...) in .env');
  }
  for (const [i, p] of parts.entries()) {
    if (/^AGE-SECRET-KEY-/i.test(p)) {
      throw new Error(
        `PM_BACKUP_RECIPIENT entry ${i + 1} is an age PRIVATE key: remove it from .env and keep it offline; ` +
          'only the public key (age-keygen -y) belongs on the server',
      );
    }
    if (!RECIPIENT_RE.test(p)) {
      throw new Error(`PM_BACKUP_RECIPIENT entry ${i + 1} is not an age X25519 public key (age1...)`);
    }
  }
  return parts;
}

/** `--expect-sha256`: 64 hex digits, normalised to lower case. */
export function parseExpectedSha256(raw: string | undefined): string {
  const v = (raw ?? '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(v)) {
    throw new Error('--expect-sha256 must be the 64-hex-digit SHA-256 printed by the backup run');
  }
  return v.toLowerCase();
}

/** A restore archive argument: a plain file name inside the backup directory. */
export function checkArchiveArgument(raw: string | undefined): string {
  const v = raw ?? '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v) || v.length > 255) {
    throw new Error('--archive must be the file name of an archive in PM_BACKUP_DIR (no path)');
  }
  return v;
}

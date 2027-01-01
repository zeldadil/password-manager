/**
 * ADR-015 archive names, retention, recipients and argument checks
 * (t_41f1c1ec) — pure functions of src/ops/archive.ts and src/ops/schema-version.ts.
 * Synthetic values only (AR-4): the recipients below are well-formed but
 * belong to no key pair.
 */

import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  archiveName,
  checkArchiveArgument,
  isoWeekKey,
  parseArchiveName,
  parseExpectedSha256,
  parseKeep,
  parseRecipients,
  selectArchivesToPrune,
  utcStamp,
} from '../src/ops/archive';
import { compareSchema, journalSchemaTag } from '../src/ops/schema-version';

const FAKE_RECIPIENT_A = `age1${'q'.repeat(58)}`;
const FAKE_RECIPIENT_B = `age1${'p'.repeat(58)}`;

/** Archive name at a given UTC instant (schema tag 5). */
const at = (iso: string) => archiveName(new Date(iso), 5);

describe('archive names (§3)', () => {
  it('pm-backup-<UTC stamp>-<schema tag>.db.age, sortable stamp', () => {
    expect(utcStamp(new Date('2027-01-02T03:04:05.678Z'))).toBe('20270102T030405Z');
    expect(archiveName(new Date('2027-01-02T03:04:05Z'), 1798583150666)).toBe(
      'pm-backup-20270102T030405Z-1798583150666.db.age',
    );
    expect(archiveName(new Date('2027-01-02T03:04:05Z'), null)).toBe('pm-backup-20270102T030405Z-0.db.age');
  });

  it('parses its own names and nothing else', () => {
    expect(parseArchiveName('pm-backup-20270102T030405Z-42.db.age')).toEqual({
      name: 'pm-backup-20270102T030405Z-42.db.age',
      stamp: '20270102T030405Z',
      schemaTag: 42,
    });
    for (const bad of [
      'pm-backup-20271302T030405Z-42.db.age', // month 13
      'pm-backup-20270230T030405Z-42.db.age', // 30 February
      'pm-backup-20270102T030405Z-42.db.age.sha256',
      'pm-backup-20270102T030405Z-42.db',
      'keep-b1.db.age',
      'x-pm-backup-20270102T030405Z-42.db.age',
      '.pm-backup-20270102T030405Z-42.db.age.partial',
    ]) {
      expect(parseArchiveName(bad), bad).toBeNull();
    }
  });

  it('ISO-8601 weeks across the year boundary', () => {
    expect(isoWeekKey('20261228T000000Z')).toBe('2026-W53'); // Monday
    expect(isoWeekKey('20270101T000000Z')).toBe('2026-W53'); // Friday
    expect(isoWeekKey('20270103T235959Z')).toBe('2026-W53'); // Sunday
    expect(isoWeekKey('20270104T000000Z')).toBe('2027-W01'); // Monday
    expect(isoWeekKey('20250101T000000Z')).toBe('2025-W01'); // Wednesday
    expect(isoWeekKey('20241230T000000Z')).toBe('2025-W01'); // Monday, belongs to 2025
  });
});

describe('retention (§4): 7 daily + 4 weekly by default', () => {
  it('keeps the newest archive of each of the last 7 days that have one', () => {
    const names = Array.from({ length: 10 }, (_, i) => at(`2027-03-${String(10 + i).padStart(2, '0')}T02:00:00Z`));
    const pruned = selectArchivesToPrune(names, 7, 0);
    expect(pruned.sort()).toEqual(names.slice(0, 3).sort()); // 10, 11, 12 March go
  });

  it('counts days that HAVE an archive: a gap of failed backups never ages the last good ones out', () => {
    const names = [at('2027-01-01T02:00:00Z'), at('2027-01-02T02:00:00Z'), at('2027-03-01T02:00:00Z')];
    expect(selectArchivesToPrune(names, 7, 0)).toEqual([]);
  });

  it('several archives the same day: only the newest of that day counts as its daily', () => {
    const early = at('2027-03-10T01:00:00Z');
    const late = at('2027-03-10T23:00:00Z');
    expect(selectArchivesToPrune([early, late], 7, 0)).toEqual([early]);
  });

  it('weekly slots keep older archives past the daily window', () => {
    // One archive per day for 5 weeks (Mon 2027-03-01 … Sun 2027-04-04).
    const names: string[] = [];
    for (let d = 0; d < 35; d++) {
      names.push(at(new Date(Date.UTC(2027, 2, 1 + d, 2)).toISOString()));
    }
    const kept = names.filter((n) => !selectArchivesToPrune(names, 7, 4).includes(n));
    // 7 daily = 29 Mar … 4 Apr; weekly = newest of the 4 newest ISO weeks:
    // Sun 4 Apr (already daily), Sun 28 Mar, Sun 21 Mar, Sun 14 Mar.
    expect(kept.map((n) => parseArchiveName(n)!.stamp.slice(0, 8)).sort()).toEqual([
      '20270314',
      '20270321',
      '20270328',
      '20270329',
      '20270330',
      '20270331',
      '20270401',
      '20270402',
      '20270403',
      '20270404',
    ]);
  });

  it('never considers files outside the naming scheme, and keeps the newest with keepDaily=1', () => {
    const names = ['keep-b1.db.age', 'notes.txt', at('2027-03-10T01:00:00Z'), at('2027-03-11T01:00:00Z')];
    expect(selectArchivesToPrune(names, 1, 0)).toEqual([at('2027-03-10T01:00:00Z')]);
  });

  it('retention counts come from the environment, with bounds', () => {
    expect(parseKeep(undefined, 7, 1, 'PM_BACKUP_KEEP_DAILY')).toBe(7);
    expect(parseKeep(' ', 7, 1, 'PM_BACKUP_KEEP_DAILY')).toBe(7);
    expect(parseKeep('14', 7, 1, 'PM_BACKUP_KEEP_DAILY')).toBe(14);
    expect(parseKeep('0', 4, 0, 'PM_BACKUP_KEEP_WEEKLY')).toBe(0);
    expect(() => parseKeep('0', 7, 1, 'PM_BACKUP_KEEP_DAILY')).toThrow(/between 1 and/);
    expect(() => parseKeep('2.5', 7, 1, 'PM_BACKUP_KEEP_DAILY')).toThrow();
    expect(() => parseKeep('many', 7, 1, 'PM_BACKUP_KEEP_DAILY')).toThrow();
  });
});

describe('PM_BACKUP_RECIPIENT (§2): public keys only', () => {
  it('accepts one or more age X25519 recipients', () => {
    expect(parseRecipients(FAKE_RECIPIENT_A)).toEqual([FAKE_RECIPIENT_A]);
    expect(parseRecipients(` ${FAKE_RECIPIENT_A}, ${FAKE_RECIPIENT_B}\n`)).toEqual([FAKE_RECIPIENT_A, FAKE_RECIPIENT_B]);
  });

  it('refuses an empty value', () => {
    expect(() => parseRecipients(undefined)).toThrow(/not set/);
    expect(() => parseRecipients(' , ')).toThrow(/not set/);
  });

  it('refuses a pasted private key, and the message never repeats it', () => {
    const pasted = `AGE-SECRET-KEY-1${'Q'.repeat(58)}`;
    let message = '';
    try {
      parseRecipients(`${FAKE_RECIPIENT_A} ${pasted}`);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/entry 2 is an age PRIVATE key/);
    expect(message).not.toContain(pasted);
    expect(message).not.toContain('Q'.repeat(10));
  });

  it('refuses anything that is not a well-formed recipient, without echoing it', () => {
    for (const bad of ['age1short', `age1${'b'.repeat(58)}`, `ssh-ed25519 ${'A'.repeat(40)}`, `AGE1${'q'.repeat(58)}`]) {
      let message = '';
      try {
        parseRecipients(bad);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, bad).toMatch(/not an age X25519 public key/);
      expect(message).not.toContain(bad);
    }
  });
});

describe('restore arguments', () => {
  it('--expect-sha256 is 64 hex digits, lower-cased', () => {
    const hex = 'AB'.repeat(32);
    expect(parseExpectedSha256(hex)).toBe('ab'.repeat(32));
    expect(() => parseExpectedSha256('ab'.repeat(31))).toThrow(/64-hex-digit/);
    expect(() => parseExpectedSha256(`${'ab'.repeat(31)}zz`)).toThrow();
    expect(() => parseExpectedSha256(undefined)).toThrow();
  });

  it('--archive is a plain file name: no path, no traversal, no hidden file', () => {
    expect(checkArchiveArgument('pm-backup-20270102T030405Z-42.db.age')).toBe('pm-backup-20270102T030405Z-42.db.age');
    expect(checkArchiveArgument('keep-b1.db.age')).toBe('keep-b1.db.age');
    for (const bad of ['../pm.db', '/data/pm.db', 'a/b.age', '.pm-backup.partial', '', '..']) {
      expect(() => checkArchiveArgument(bad), bad).toThrow(/file name of an archive/);
    }
  });
});

describe('schema version (§7)', () => {
  it('the build tag is the newest journal entry', () => {
    const tag = journalSchemaTag(join(import.meta.dirname, '..', 'migrations'));
    expect(Number.isSafeInteger(tag)).toBe(true);
    expect(tag).toBeGreaterThan(1_700_000_000_000);
  });

  it('pending / up-to-date / newer', () => {
    expect(compareSchema(null, 10)).toBe('pending');
    expect(compareSchema(9, 10)).toBe('pending');
    expect(compareSchema(10, 10)).toBe('up-to-date');
    expect(compareSchema(11, 10)).toBe('newer');
  });
});

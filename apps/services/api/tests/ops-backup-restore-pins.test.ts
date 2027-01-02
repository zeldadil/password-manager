/**
 * ADR-015 backup / restore: specs that pin the verify-then-use properties QA's
 * round-2 review of PR #288 found unpinned (t_7a62a0c5, follow-up of
 * t_41f1c1ec). Each `Qn` spec is named after the QA mutant it kills; the
 * mutants script and its transcript are in tests/evidence/t_7a62a0c5/.
 *
 *   Q5  restore: the SHA-256 compared with --expect-sha256 is the hash of the
 *       bytes copied to the private file (the bytes age decrypts), never a
 *       re-read of the backup-dir path. The attacker (ADR-015 §3: write access
 *       to PM_BACKUP_DIR only) swaps the archive right AFTER the restore opened
 *       it, i.e. between the copy and any later hash of the path.
 *   Q4  restore: the archive is opened non-blocking, so a FIFO named like an
 *       archive is refused at once instead of hanging the restore forever.
 *   Q1  backup: the post-write verification compares the ON-DISK archive with
 *       the hash of age's output; an archive replaced after the rename is not
 *       verified and nothing is pruned (§4).
 *   Q2  backup: the same verification compares the `.sha256` file with that
 *       hash; a `.sha256` replaced after it was written fails it too.
 *   Q6  restore (low, defence in depth): the private copy is created 0600 and
 *       exclusively, independent of the CLI's umask 077.
 *
 * Q5, Q1 and Q2 run the command functions in-process with a pass-through
 * `node:fs` mock whose hooks play the attacker at an exact point (after
 * `openSync`, `renameSync`, `writeFileSync`), plus a fake `age` (header +
 * gzip, no cryptography). Q4 runs the CLI as a child process under a hard
 * timeout, because a blocking open() would freeze an in-process test worker.
 * Synthetic data only (AR-4).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../src/schema';
import { openTestSqlite } from './helpers/test-sqlite';
import { AGE_HEADER, runBackup } from '../src/ops/backup';
import { runRestore } from '../src/ops/restore';
import { journalSchemaTag } from '../src/ops/schema-version';

type Fs = typeof import('node:fs');

/** Attacker hooks, fired by the pass-through fs mock AFTER the real call. Each spec resets them. */
const hooks = vi.hoisted(() => ({
  afterOpen: null as null | ((path: string, flags: unknown, fs: Fs, fd: number) => void),
  afterRename: null as null | ((from: string, to: string, fs: Fs) => void),
  afterWriteFile: null as null | ((path: string, fs: Fs) => void),
}));

vi.mock('node:fs', async (orig) => {
  const actual = await orig<Fs>();
  const openSync = ((...args: Parameters<Fs['openSync']>) => {
    const fd = actual.openSync(...args);
    hooks.afterOpen?.(String(args[0]), args[1], actual, fd);
    return fd;
  }) as Fs['openSync'];
  const renameSync = ((...args: Parameters<Fs['renameSync']>) => {
    actual.renameSync(...args);
    hooks.afterRename?.(String(args[0]), String(args[1]), actual);
  }) as Fs['renameSync'];
  const writeFileSync = ((...args: Parameters<Fs['writeFileSync']>) => {
    actual.writeFileSync(...args);
    hooks.afterWriteFile?.(String(args[0]), actual);
  }) as Fs['writeFileSync'];
  const patched = { openSync, renameSync, writeFileSync };
  return { ...actual, ...patched, default: { ...actual, ...patched } };
});

const API_DIR = join(import.meta.dirname, '..');
const MIGRATIONS = join(API_DIR, 'migrations');
const BUILD_TAG = journalSchemaTag(MIGRATIONS);
const FAKE_RECIPIENT = `age1${'q'.repeat(58)}`;

const tmp = mkdtempSync(join(tmpdir(), 'pm-t7a62a0c5-'));
const fakeAge = join(tmp, 'bin', 'age');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => {
  hooks.afterOpen = null;
  hooks.afterRename = null;
  hooks.afterWriteFile = null;
});

beforeAll(() => {
  mkdirSync(dirname(fakeAge));
  writeFileSync(
    fakeAge,
    [
      '#!/bin/sh',
      '# Test double of age: --encrypt prepends the age v1 header to stdin;',
      '# --decrypt -i - FILE strips it (the identity is not read). No cryptography.',
      'mode=$1; shift',
      `if [ "$mode" = --encrypt ]; then echo "${AGE_HEADER.trimEnd()}"; cat`,
      `elif [ "$mode" = --decrypt ]; then tail -c +${AGE_HEADER.length + 1} "$3"`,
      'else exit 64; fi',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
});

let seq = 0;
function freshDir(label: string): { root: string; data: string; backups: string; db: string } {
  const root = join(tmp, `${label}-${++seq}`);
  const data = join(root, 'data');
  const backups = join(root, 'backups');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  mkdirSync(backups, { recursive: true, mode: 0o700 });
  return { root, data, backups, db: join(data, 'pm.db') };
}

/** A migrated database holding one synthetic user; returns that user's e-mail (the marker of which DB it is). */
function seedDatabase(path: string): string {
  const sql = openTestSqlite(path);
  try {
    migrate(drizzle(sql, { schema }), { migrationsFolder: MIGRATIONS });
    const email = `pin-${randomBytes(4).toString('hex')}@example.test`;
    const now = Date.now();
    sql
      .prepare(
        `INSERT INTO users (id, email, username, salt, kdf_params, vault_key_encrypted, vault_key_iv, vault_key_tag,
           verifier_secret, server_salt, verifier_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), email, email.split('@')[0], randomBytes(16), randomBytes(32), randomBytes(12), randomBytes(16),
        randomBytes(32), randomBytes(32), randomBytes(32), now, now);
    return email;
  } finally {
    sql.close();
  }
}

/** The fake age's archive format: age v1 header line + gzip(database). */
const fakeArchiveOf = (db: string) => Buffer.concat([Buffer.from(AGE_HEADER), gzipSync(readFileSync(db))]);
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

describe('restore: the hashed bytes are the decrypted bytes (Q5)', () => {
  /** A genuine and a forged archive of two different databases, both in the fake age format. */
  function twoArchives(d: ReturnType<typeof freshDir>) {
    const genuineDb = join(d.root, 'genuine.db');
    const forgedDb = join(d.root, 'forged.db');
    const genuineEmail = seedDatabase(genuineDb);
    const forgedEmail = seedDatabase(forgedDb);
    return { genuine: fakeArchiveOf(genuineDb), forged: fakeArchiveOf(forgedDb), genuineEmail, forgedEmail };
  }
  const restoreOpts = (d: ReturnType<typeof freshDir>, archive: string, expectSha256: string, log: string[]) => ({
    dbPath: d.db,
    backupDir: d.backups,
    archive,
    expectSha256,
    migrationsFolder: MIGRATIONS,
    ageBin: fakeAge,
    log: (l: string) => log.push(l),
  });

  it('control: the in-process restore of the genuine archive installs the genuine database', async () => {
    const d = freshDir('q5-control');
    const a = twoArchives(d);
    const name = `pm-backup-20270101T000000Z-${BUILD_TAG}.db.age`;
    writeFileSync(join(d.backups, name), a.genuine, { mode: 0o600 });
    const log: string[] = [];
    await runRestore(restoreOpts(d, name, sha(a.genuine), log));
    expect(log.some((l) => l.startsWith('[restore] 7/7'))).toBe(true);
    expect(readFileSync(d.db).includes(Buffer.from(a.genuineEmail))).toBe(true);
    expect(readdirSync(d.data)).toEqual(['pm.db']);
  });

  it('Q6: the private copy is created mode 0600 whatever the process umask, and a new file (O_EXCL)', async () => {
    // The CLI sets umask 077 anyway; this pins the copy's own mode so it never
    // depends on that (defence in depth, QA round 2 Q6).
    const d = freshDir('q6');
    const a = twoArchives(d);
    const name = `pm-backup-20270101T000000Z-${BUILD_TAG}.db.age`;
    writeFileSync(join(d.backups, name), a.genuine, { mode: 0o600 });
    const seen: Array<{ mode: number; excl: boolean }> = [];
    hooks.afterOpen = (path, flags, fs, fd) => {
      if (dirname(path) === d.data && /^\.pm-restore-\d+-\d+\.db\.age$/.test(path.split('/').pop()!)) {
        const f = typeof flags === 'number' ? flags : 0;
        seen.push({ mode: fs.fstatSync(fd).mode & 0o777, excl: (f & constants.O_EXCL) !== 0 && (f & constants.O_CREAT) !== 0 });
      }
    };
    const previous = process.umask(0o022);
    try {
      await runRestore(restoreOpts(d, name, sha(a.genuine), []));
    } finally {
      process.umask(previous);
    }
    expect(seen).toEqual([{ mode: 0o600, excl: true }]);
  });

  it('Q5: a genuine archive renamed over the forged one right AFTER the open is not used to pass the check — refused, forged DB never installed', async () => {
    // At open time the path holds the FORGED archive; the attacker then puts the
    // GENUINE one (whose SHA-256 the operator recorded) at the path. A restore
    // that hashes anything but the descriptor it copied from would see the
    // genuine hash, pass the check, and decrypt the forged private copy.
    const d = freshDir('q5');
    const a = twoArchives(d);
    const name = `pm-backup-20270101T000000Z-${BUILD_TAG}.db.age`;
    const archivePath = join(d.backups, name);
    const staged = join(d.backups, '.staged');
    writeFileSync(archivePath, a.forged, { mode: 0o600 });
    writeFileSync(staged, a.genuine, { mode: 0o600 });
    let swapped = false;
    hooks.afterOpen = (path, flags, fs) => {
      if (path === archivePath && typeof flags === 'number' && (flags & constants.O_NOFOLLOW) !== 0) {
        hooks.afterOpen = null;
        fs.renameSync(staged, archivePath);
        swapped = true;
      }
    };
    const log: string[] = [];

    await expect(runRestore(restoreOpts(d, name, sha(a.genuine), log))).rejects.toThrow(/SHA-256 mismatch/);

    // The race really happened: the path now holds the genuine archive.
    expect(swapped).toBe(true);
    expect(sha(readFileSync(archivePath))).toBe(sha(a.genuine));
    // ...and nothing was restored: no database, no temporary file, no step past 1/7.
    expect(existsSync(d.db)).toBe(false);
    expect(readdirSync(d.data)).toEqual([]);
    expect(log).toEqual([]);
  });

  it('Q5 (reverse swap): a forged archive renamed over the genuine one right after the open is never installed', async () => {
    const d = freshDir('q5-reverse');
    const a = twoArchives(d);
    const name = `pm-backup-20270101T000000Z-${BUILD_TAG}.db.age`;
    const archivePath = join(d.backups, name);
    const staged = join(d.backups, '.staged');
    writeFileSync(archivePath, a.genuine, { mode: 0o600 });
    writeFileSync(staged, a.forged, { mode: 0o600 });
    hooks.afterOpen = (path, flags, fs) => {
      if (path === archivePath && typeof flags === 'number' && (flags & constants.O_NOFOLLOW) !== 0) {
        hooks.afterOpen = null;
        fs.renameSync(staged, archivePath);
      }
    };
    const log: string[] = [];
    // Either outcome is safe — refused, or the genuine DB installed — but never the forged one.
    await runRestore(restoreOpts(d, name, sha(a.genuine), log)).catch(() => undefined);
    expect(sha(readFileSync(archivePath))).toBe(sha(a.forged));
    if (existsSync(d.db)) {
      const restored = readFileSync(d.db);
      expect(restored.includes(Buffer.from(a.forgedEmail))).toBe(false);
      expect(restored.includes(Buffer.from(a.genuineEmail))).toBe(true);
    }
  });
});

describe('restore: a FIFO in the backup dir (Q4)', () => {
  it('Q4: a FIFO named like an archive is refused as "not a regular file" at once, the restore never blocks', () => {
    const d = freshDir('q4');
    const name = `pm-backup-20270101T000000Z-${BUILD_TAG}.db.age`;
    const fifo = spawnSync('mkfifo', [join(d.backups, name)], { encoding: 'utf8' });
    expect(fifo.status, fifo.stderr).toBe(0);
    const started = Date.now();
    // A blocking open() of a FIFO with no writer never returns: run the CLI as a
    // child under a hard timeout so that mutant fails the spec instead of
    // freezing the worker.
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/ops/backup-cli.ts', 'restore', '--archive', name, '--expect-sha256', '0'.repeat(64)], {
      cwd: API_DIR,
      input: 'FAKE_ID_OK',
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: tmp, DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups },
      timeout: 15_000,
      killSignal: 'SIGKILL',
    });
    const elapsed = Date.now() - started;
    const out = `${r.stdout}${r.stderr}`;
    expect(r.error, `restore did not return within 15 s (blocked on the FIFO?) ${out}`).toBeUndefined();
    expect(r.status, out).toBe(1);
    expect(out).toMatch(new RegExp(`archive ${name.replace(/\./g, '\\.')} is not a regular file`));
    expect(elapsed).toBeLessThan(15_000);
    expect(readdirSync(d.data)).toEqual([]);
  }, 30_000);
});

describe('backup: post-write verification of what is on disk (Q1, Q2)', () => {
  const OLD = ['pm-backup-20200101T000000Z-1.db.age', 'pm-backup-20200102T000000Z-1.db.age'];
  function prepared(label: string) {
    const d = freshDir(label);
    seedDatabase(d.db);
    for (const n of OLD) {
      writeFileSync(join(d.backups, n), 'old', { mode: 0o600 });
      writeFileSync(join(d.backups, `${n}.sha256`), 'old', { mode: 0o600 });
    }
    return d;
  }
  const backupOpts = (d: ReturnType<typeof freshDir>, log: string[]) => ({
    dbPath: d.db,
    backupDir: d.backups,
    recipients: [FAKE_RECIPIENT],
    keepDaily: 1,
    keepWeekly: 0,
    ageBin: fakeAge,
    log: (l: string) => log.push(l),
  });
  const newArchives = (d: ReturnType<typeof freshDir>) =>
    readdirSync(d.backups).filter((n) => n.endsWith('.db.age') && !OLD.includes(n));
  function expectNothingPruned(d: ReturnType<typeof freshDir>, log: string[]) {
    expect(log.some((l) => l.includes('retention: deleted'))).toBe(false);
    const names = readdirSync(d.backups);
    for (const n of OLD) {
      expect(names).toContain(n);
      expect(names).toContain(`${n}.sha256`);
    }
    expect(newArchives(d)).toHaveLength(1); // the new one is kept for inspection
    expect(readdirSync(d.data)).toEqual(['pm.db']); // clear snapshot removed
  }

  it('control: the in-process backup verifies, returns the SHA-256 of the archive on disk, then prunes', async () => {
    const d = prepared('q12-control');
    const log: string[] = [];
    const r = await runBackup(backupOpts(d, log));
    const archive = join(d.backups, r.archive);
    expect(r.sha256).toBe(sha(readFileSync(archive)));
    expect(readFileSync(`${archive}.sha256`, 'utf8')).toBe(`${r.sha256}  ${r.archive}\n`);
    expect([...r.pruned].sort()).toEqual(OLD);
    for (const n of OLD) expect(log).toContain(`[backup] retention: deleted ${n}`);
  });

  it('Q1: an archive altered on disk right after the rename (age header and .sha256 intact) fails verification — rejected, nothing pruned, no SHA-256 returned', async () => {
    const d = prepared('q1');
    let tampered = '';
    hooks.afterRename = (_from, to, fs) => {
      if (dirname(to) === d.backups && to.endsWith('.db.age')) {
        hooks.afterRename = null;
        const buf = fs.readFileSync(to);
        buf[buf.length - 1] ^= 0x01; // past the header: only the on-disk hash can see it
        fs.writeFileSync(to, buf);
        tampered = to;
      }
    };
    const log: string[] = [];

    await expect(runBackup(backupOpts(d, log))).rejects.toThrow(
      /verification of pm-backup-\S+ failed after writing: archive kept, nothing pruned/,
    );

    expect(tampered).not.toBe('');
    // Only the "on-disk bytes == hash of age's output" conjunct can catch this:
    // the header is intact and the .sha256 holds the hash of age's output.
    const onDisk = readFileSync(tampered);
    expect(onDisk.subarray(0, AGE_HEADER.length).toString('latin1')).toBe(AGE_HEADER);
    const recorded = readFileSync(`${tampered}.sha256`, 'utf8').split(/\s+/)[0];
    expect(recorded).toMatch(/^[0-9a-f]{64}$/);
    expect(recorded).not.toBe(sha(onDisk));
    expectNothingPruned(d, log);
  });

  it('Q2: a .sha256 replaced right after it was written (archive intact) fails verification — rejected, nothing pruned, no SHA-256 returned', async () => {
    const d = prepared('q2');
    let replaced = '';
    hooks.afterWriteFile = (path, fs) => {
      if (dirname(path) === d.backups && path.endsWith('.db.age.sha256')) {
        hooks.afterWriteFile = null;
        const name = path.split('/').pop()!.replace(/\.sha256$/, '');
        fs.writeFileSync(path, `${sha('forged archive')}  ${name}\n`);
        replaced = path;
      }
    };
    const log: string[] = [];

    await expect(runBackup(backupOpts(d, log))).rejects.toThrow(
      /verification of pm-backup-\S+ failed after writing: archive kept, nothing pruned/,
    );

    expect(replaced).not.toBe('');
    // Only the ".sha256 == hash of age's output" conjunct can catch this: the
    // archive on disk is exactly age's output (header intact, not altered).
    const archive = replaced.replace(/\.sha256$/, '');
    const onDisk = readFileSync(archive);
    expect(onDisk.subarray(0, AGE_HEADER.length).toString('latin1')).toBe(AGE_HEADER);
    expect(readFileSync(replaced, 'utf8').split(/\s+/)[0]).not.toBe(sha(onDisk));
    expectNothingPruned(d, log);
  });
});

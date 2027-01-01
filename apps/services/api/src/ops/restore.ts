/**
 * ADR-015 operator restore (§5, §6, §7) — t_41f1c1ec.
 *
 * Every step is required and the first failure stops the restore; the live
 * database is only touched after steps 1 to 4 have passed:
 *   1. the archive is opened ONCE (O_NOFOLLOW, must be a regular file) and
 *      copied from that single descriptor into a private 0600 file on the
 *      data volume while it is hashed; that SHA-256 must equal
 *      `--expect-sha256`, the value the operator recorded OFF the host (never
 *      the `.sha256` next to the archive, §3). Everything after this step
 *      reads the private copy only: an attacker who can write PM_BACKUP_DIR
 *      (the §3 threat) can no longer swap the archive between the check and
 *      the decryption (QA review round 1, B1), because the hashed bytes ARE
 *      the decrypted bytes and the data volume is not writable by them;
 *   2. age decrypts the private copy (identity on standard input, inherited by age: this
 *      process never reads, copies or stores the private key) and gunzip
 *      writes the clear database to the data volume, mode 0600, never to the
 *      backup directory; the clear file is deleted on any later failure;
 *   3. integrity_check and foreign_key_check pass;
 *   4. the backup's schema is not newer than this build (§7);
 *   5. (the `api` container is stopped — checked by the host wrapper
 *      deploy/backup/pm-backup.sh, which refuses to start the restore while
 *      `api` runs; this container has no Docker access by design);
 *   6. every session is deleted from the restored file, in one transaction
 *      (§6) — done on the verified copy, so the API can never open the
 *      restored file with its old sessions;
 *   7. the current pm.db and its -journal/-wal/-shm are moved aside together
 *      as `*.before-restore-<timestamp>` (never deleted, SEC-001 Vector 7),
 *      and the restored file is put in place (mode 0600).
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  createWriteStream,
  existsSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { utcStamp } from './archive';
import { firstLine } from './backup';
import { SCHEMA_NEWER_MESSAGE, compareSchema, journalSchemaTag } from './schema-version';
import { OpsError, checkDatabase, purgeSessions, removeIfExists } from './sqlite-file';

export interface RestoreOptions {
  dbPath: string;
  backupDir: string;
  archive: string;
  expectSha256: string;
  migrationsFolder: string;
  now?: Date;
  ageBin?: string;
  log?: (line: string) => void;
}

export interface RestoreResult {
  schemaTag: number | null;
  movedAside: string[];
  purged: { sessions: number; refreshTokens: number };
}

/**
 * Step 1: open `source` once — no symlink (O_NOFOLLOW), no blocking on a FIFO
 * (O_NONBLOCK), regular file only (fstat on the SAME descriptor) — and copy
 * it from that descriptor into `dest` (created exclusively, mode 0600) while
 * hashing. Returns the SHA-256 of exactly the bytes written to `dest`.
 */
export function copyArchivePrivately(source: string, name: string, dest: string): string {
  let fd: number;
  try {
    fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new OpsError(`archive ${name} not found in the backup directory`);
    if (code === 'ELOOP') throw new OpsError(`archive ${name} is not a regular file (symbolic link)`);
    throw new OpsError(`cannot open archive ${name} (${code ?? 'unknown error'})`);
  }
  try {
    if (!fstatSync(fd).isFile()) throw new OpsError(`archive ${name} is not a regular file`);
    const out = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      const hash = createHash('sha256');
      const buf = Buffer.allocUnsafe(1 << 20);
      for (;;) {
        const n = readSync(fd, buf, 0, buf.length, null);
        if (n === 0) break;
        hash.update(buf.subarray(0, n));
        let off = 0;
        while (off < n) off += writeSync(out, buf, off, n - off);
      }
      fsyncSync(out);
      return hash.digest('hex');
    } finally {
      closeSync(out);
    }
  } finally {
    closeSync(fd);
  }
}

/** Step 2: decrypt `archive` (identity = this process's stdin) into `dest`. */
async function ageDecrypt(ageBin: string, archive: string, dest: string): Promise<void> {
  const child = spawn(ageBin, ['--decrypt', '-i', '-', archive], { stdio: ['inherit', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => {
    stderr += d;
  });
  const exited = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
  let gunzipError: unknown = null;
  try {
    await pipeline(child.stdout, createGunzip(), createWriteStream(dest, { mode: 0o600, flags: 'wx' }));
  } catch (err: unknown) {
    gunzipError = err;
  }
  const code = await exited.catch(() => 1);
  if (code !== 0) {
    throw new OpsError(
      `age could not decrypt the archive (wrong identity, or not an archive for these keys): ${firstLine(stderr)}`,
    );
  }
  if (gunzipError) throw new OpsError('the decrypted archive is not a gzip-compressed database');
}

/** Step 7: move the live database and its side files aside, together. */
export function moveLiveDatabaseAside(dbPath: string, stamp: string): string[] {
  const moved: string[] = [];
  for (const f of [dbPath, `${dbPath}-journal`, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (!existsSync(f)) continue;
    const aside = `${f}.before-restore-${stamp}`;
    if (existsSync(aside)) throw new OpsError(`${aside} already exists`);
    renameSync(f, aside);
    chmodSync(aside, 0o600);
    moved.push(aside);
  }
  return moved;
}

export async function runRestore(opts: RestoreOptions): Promise<RestoreResult> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const ageBin = opts.ageBin ?? 'age';
  const now = opts.now ?? new Date();
  const stamp = utcStamp(now);
  const archivePath = join(opts.backupDir, opts.archive);
  const dataDir = dirname(opts.dbPath);
  const sealed = join(dataDir, `.pm-restore-${process.pid}-${now.getTime()}.db.age`);
  const clear = join(dataDir, `.pm-restore-${process.pid}-${now.getTime()}.db`);
  removeIfExists(sealed);
  removeIfExists(clear);
  try {
    // 1. origin/corruption: the value recorded off the host, computed on the
    //    private copy that step 2 decrypts (same bytes, B1).
    const actual = copyArchivePrivately(archivePath, opts.archive, sealed);
    if (actual !== opts.expectSha256) {
      throw new OpsError(
        'SHA-256 mismatch: the archive is not the one whose SHA-256 you recorded (altered, truncated or replaced); nothing was restored',
      );
    }
    log('[restore] 1/7 SHA-256 matches the recorded value (private copy on the data volume, the copy that is decrypted)');

    // 2. decrypt the private copy + decompress to the data volume (0600).
    await ageDecrypt(ageBin, sealed, clear);
    removeIfExists(sealed);
    chmodSync(clear, 0o600);
    log('[restore] 2/7 archive decrypted to the data volume (mode 0600)');

    // 3. integrity.
    const { schemaTag } = checkDatabase(clear);
    log('[restore] 3/7 integrity_check and foreign_key_check passed');

    // 4. not newer than this build (§7).
    const buildTag = journalSchemaTag(opts.migrationsFolder);
    if (compareSchema(schemaTag, buildTag) === 'newer') {
      throw new OpsError(
        `${SCHEMA_NEWER_MESSAGE} (backup schema tag ${schemaTag}, build ${buildTag}): ` +
          'restore it with the image of the version that made it; nothing was restored',
      );
    }
    log(`[restore] 4/7 backup schema ${schemaTag ?? 0} is not newer than this build (${buildTag})`);
    log('[restore] 5/7 api is stopped (checked by pm-backup.sh before this container started)');

    // 6. sessions revoked since the backup must not come back (§6).
    const purged = purgeSessions(clear);
    chmodSync(clear, 0o600);
    log(`[restore] 6/7 every session invalidated (${purged.sessions} session(s), ${purged.refreshTokens} refresh token(s) deleted)`);

    // 7. swap.
    const movedAside = moveLiveDatabaseAside(opts.dbPath, stamp);
    renameSync(clear, opts.dbPath);
    chmodSync(opts.dbPath, 0o600);
    log(
      `[restore] 7/7 restored database in place; previous files kept as: ${movedAside.length ? movedAside.map((p) => p.split('/').pop()).join(', ') : '(none, fresh volume)'}`,
    );
    return { schemaTag, movedAside, purged };
  } finally {
    removeIfExists(sealed);
    removeIfExists(clear);
  }
}

/** Printed after a successful restore (§6: the operator must tell every user). */
export const RESTORE_NOTICE = [
  'IMPORTANT — the database is back to the moment of the backup:',
  '  - everything since then is LOST: new entries, edits, deletions, new accounts, and MASTER PASSWORD CHANGES;',
  '  - a user who changed their master password since the backup has the OLD one again and must change it again;',
  '  - every user must unlock again (all sessions were invalidated).',
  'Tell every user. After a restore that follows a compromise, also rotate JWT_SECRET.',
  'Then start the API: docker compose up -d',
].join('\n');

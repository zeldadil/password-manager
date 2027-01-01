/**
 * ADR-015 operator backup (§1 to §4) — t_41f1c1ec.
 *
 *   1. expire the §8 pre-migration snapshot (the daily job enforces the 7 days);
 *   2. hot-consistent snapshot of the live database (VACUUM INTO) on the data
 *      volume, mode 0600, never in the backup directory in clear;
 *   3. integrity_check + foreign_key_check, or no archive and exit non-zero;
 *   4. gzip, then encrypt with `age` to the recipient PUBLIC key(s) — a
 *      standard tool, no project cryptography; the private key is offline;
 *   5. age's output is written by this process to `<archive>.partial`
 *      (exclusive create) and hashed on the way — the printed SHA-256 is the
 *      hash of the bytes age produced, never of a path re-read from the
 *      backup directory; rename to the final name, write `.sha256`, then
 *      verify what is on disk (re-read: SHA-256 and age header);
 *   6. only then apply retention; the clear snapshot is deleted in every case.
 *
 * Prints the archive name and its SHA-256 for the operator to record OFF the
 * host (§3). Nothing secret passes through this module: the recipients are
 * public keys and are not printed anyway.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  createReadStream,
  createWriteStream,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type TransformCallback } from 'node:stream';
import { createGzip } from 'node:zlib';
import { SHA256_SUFFIX, archiveName, selectArchivesToPrune } from './archive';
import { expirePreMigrationSnapshots } from './pre-migration';
import { OpsError, checkDatabase, removeIfExists, snapshotDatabase } from './sqlite-file';

export const AGE_HEADER = 'age-encryption.org/v1\n';

export interface BackupOptions {
  dbPath: string;
  backupDir: string;
  recipients: string[];
  keepDaily: number;
  keepWeekly: number;
  now?: Date;
  ageBin?: string;
  log?: (line: string) => void;
}

export interface BackupResult {
  archive: string;
  sha256: string;
  pruned: string[];
  schemaTag: number | null;
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

export function assertPrivateDir(dir: string): void {
  let st;
  try {
    st = statSync(dir);
  } catch {
    throw new OpsError(`backup directory ${dir} does not exist (set PM_BACKUP_DIR and create it, owner uid 10001, mode 0700)`);
  }
  if (!st.isDirectory()) throw new OpsError(`backup directory ${dir} is not a directory`);
  try {
    chmodSync(dir, 0o700);
  } catch {
    throw new OpsError(`cannot restrict ${dir} to mode 0700: it must be owned by uid ${process.getuid?.() ?? '?'}`);
  }
}

/**
 * Run age, feeding `input` on stdin; age's output (stdout) is written by THIS
 * process to `out` (created exclusively, mode 0600) and hashed on the way.
 * Resolves with the SHA-256 of exactly the bytes age produced, so the value
 * printed for the operator never comes from re-reading a path in the backup
 * directory (which an attacker with write access there could have replaced).
 */
async function ageEncrypt(ageBin: string, recipients: string[], input: NodeJS.ReadableStream, out: string): Promise<string> {
  const args = ['--encrypt', ...recipients.flatMap((r) => ['-r', r])];
  const child = spawn(ageBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => {
    stderr += d;
  });
  const exited = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
  const hash = createHash('sha256');
  const tap = new Transform({
    transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  const results = await Promise.allSettled([
    pipeline(input, child.stdin),
    pipeline(child.stdout, tap, createWriteStream(out, { flags: 'wx', mode: 0o600 })),
  ]);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) {
    child.kill();
    const code = await exited.catch(() => 1);
    const reason = firstLine(stderr) || (code !== 0 ? `exit ${code}` : failed.reason instanceof Error ? failed.reason.message : 'pipe error');
    throw new OpsError(`age encryption failed: ${reason}`);
  }
  const code = await exited;
  if (code !== 0) throw new OpsError(`age encryption failed (exit ${code}): ${firstLine(stderr)}`);
  return hash.digest('hex');
}

export function firstLine(text: string): string {
  return text.split('\n').find((l) => l.trim() !== '')?.trim().slice(0, 300) ?? '';
}

function fsyncPath(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export async function runBackup(opts: BackupOptions): Promise<BackupResult> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const ageBin = opts.ageBin ?? 'age';
  const now = opts.now ?? new Date();
  if (opts.recipients.length === 0) throw new OpsError('no age recipient');

  // §8: the daily backup job is what enforces the 7-day limit in practice.
  expirePreMigrationSnapshots(opts.dbPath, now.getTime(), (l) => log(`[backup] ${l}`));

  assertPrivateDir(opts.backupDir);
  const dataDir = dirname(opts.dbPath);
  const snapshot = join(dataDir, `.pm-backup-snapshot-${process.pid}-${now.getTime()}.db`);
  let partial: string | null = null;
  try {
    try {
      statSync(opts.dbPath);
    } catch {
      throw new OpsError(`no database at ${opts.dbPath}: nothing to back up`);
    }
    snapshotDatabase(opts.dbPath, snapshot);
    const { schemaTag } = checkDatabase(snapshot);
    const name = archiveName(now, schemaTag);
    const final = join(opts.backupDir, name);
    partial = join(opts.backupDir, `.${name}.partial`);
    removeIfExists(partial);
    try {
      statSync(final);
      throw new OpsError(`archive ${name} already exists`);
    } catch (err: unknown) {
      if (err instanceof OpsError) throw err;
    }

    const sha256 = await ageEncrypt(ageBin, opts.recipients, createReadStream(snapshot).pipe(createGzip({ level: 6 })), partial);
    chmodSync(partial, 0o600);
    fsyncPath(partial);
    renameSync(partial, final);
    partial = null;
    writeFileSync(`${final}${SHA256_SUFFIX}`, `${sha256}  ${name}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(`${final}${SHA256_SUFFIX}`, 0o600);
    fsyncPath(opts.backupDir);

    // Verify what is on disk before any pruning (§4).
    const reread = await sha256File(final);
    const header = Buffer.alloc(AGE_HEADER.length);
    const fd = openSync(final, 'r');
    try {
      readSyncFully(fd, header);
    } finally {
      closeSync(fd);
    }
    const recorded = readFileSync(`${final}${SHA256_SUFFIX}`, 'utf8').split(/\s+/)[0];
    if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {
      throw new OpsError(`verification of ${name} failed after writing: archive kept, nothing pruned`);
    }

    const pruned = selectArchivesToPrune(readdirSync(opts.backupDir), opts.keepDaily, opts.keepWeekly);
    for (const old of pruned) {
      removeIfExists(join(opts.backupDir, old));
      removeIfExists(join(opts.backupDir, `${old}${SHA256_SUFFIX}`));
      log(`[backup] retention: deleted ${old}`);
    }
    return { archive: name, sha256, pruned, schemaTag };
  } finally {
    removeIfExists(snapshot);
    if (partial) removeIfExists(partial);
  }
}

function readSyncFully(fd: number, buf: Buffer): void {
  // A short archive leaves the rest of the buffer zeroed → header mismatch.
  let off = 0;
  while (off < buf.length) {
    const n = readSync(fd, buf, off, buf.length - off, off);
    if (n === 0) break;
    off += n;
  }
}

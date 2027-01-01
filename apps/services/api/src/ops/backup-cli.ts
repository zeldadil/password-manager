/**
 * ADR-015 backup / restore command (t_41f1c1ec). Entry point of the `backup`
 * compose service (profile `backup`, image target `backup` of
 * apps/services/api/Dockerfile). Operators call it through the host wrapper
 * deploy/backup/pm-backup.sh, which adds the checks that need Docker.
 *
 *   backup
 *       env PM_BACKUP_RECIPIENT  age public key(s), comma/space separated
 *           PM_BACKUP_KEEP_DAILY (default 7), PM_BACKUP_KEEP_WEEKLY (default 4)
 *   restore --archive <file name in the backup dir> --expect-sha256 <hex>
 *       the age identity (private key) file on STANDARD INPUT
 *
 * Paths: DATABASE_URL (default /data/pm.db), PM_BACKUP_TARGET (default
 * /backups, the bind mount of PM_BACKUP_DIR). Exit 0 = done, 1 = refused or
 * failed, 2 = usage. No secret is ever printed: errors name the rule, never a
 * value.
 */

import { isatty } from 'node:tty';
import { DEFAULT_KEEP_DAILY, DEFAULT_KEEP_WEEKLY, checkArchiveArgument, parseExpectedSha256, parseKeep, parseRecipients } from './archive';
import { runBackup } from './backup';
import { RESTORE_NOTICE, runRestore } from './restore';
import { OpsError, restrictUmask } from './sqlite-file';

const USAGE = [
  'usage: backup',
  '       restore --archive <file name in PM_BACKUP_DIR> --expect-sha256 <hex>   (age identity on stdin)',
].join('\n');

class UsageError extends Error {}

function parseFlags(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 2) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (a.startsWith('--') && i + 1 < args.length) {
      out[a.slice(2)] = args[++i]!;
    } else {
      throw new UsageError(`unexpected argument #${i + 1}`);
    }
  }
  return out;
}

async function main(argv: string[]): Promise<number> {
  restrictUmask(); // docker exec / compose run start at umask 022 (t_8ec891a1)
  const [command, ...rest] = argv;
  const dbPath = process.env.DATABASE_URL || '/data/pm.db';
  const backupDir = process.env.PM_BACKUP_TARGET || '/backups';

  if (command === 'backup') {
    if (rest.length > 0) throw new UsageError('backup takes no argument');
    const recipients = parseRecipients(process.env.PM_BACKUP_RECIPIENT);
    const keepDaily = parseKeep(process.env.PM_BACKUP_KEEP_DAILY, DEFAULT_KEEP_DAILY, 1, 'PM_BACKUP_KEEP_DAILY');
    const keepWeekly = parseKeep(process.env.PM_BACKUP_KEEP_WEEKLY, DEFAULT_KEEP_WEEKLY, 0, 'PM_BACKUP_KEEP_WEEKLY');
    const r = await runBackup({ dbPath, backupDir, recipients, keepDaily, keepWeekly });
    console.log(`[backup] archive: ${r.archive} (schema ${r.schemaTag ?? 0}, mode 0600)`);
    console.log(`[backup] SHA-256: ${r.sha256}`);
    console.log('[backup] Record this SHA-256 OFF this host (next to the private key, or in your password manager):');
    console.log('[backup] a restore requires it (--expect-sha256) and refuses any other archive.');
    return 0;
  }

  if (command === 'restore') {
    const flags = parseFlags(rest);
    for (const k of Object.keys(flags)) {
      if (k !== 'archive' && k !== 'expect-sha256') throw new UsageError(`unknown option --${k}`);
    }
    let archive: string;
    let expectSha256: string;
    try {
      archive = checkArchiveArgument(flags.archive);
      expectSha256 = parseExpectedSha256(flags['expect-sha256']);
    } catch (err: unknown) {
      throw new UsageError(err instanceof Error ? err.message : 'bad arguments');
    }
    if (isatty(0)) {
      throw new UsageError('pass the age identity file on standard input (pm-backup.sh restore --identity <file>)');
    }
    await runRestore({ dbPath, backupDir, archive, expectSha256, migrationsFolder: './migrations' });
    console.log(RESTORE_NOTICE);
    return 0;
  }

  throw new UsageError(command ? `unknown command ${JSON.stringify(command.slice(0, 20))}` : 'missing command');
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    if (err instanceof UsageError) {
      console.error(`[pm-backup] ${err.message}\n${USAGE}`);
      process.exit(2);
    }
    const message = err instanceof OpsError || err instanceof Error ? err.message : 'unknown error';
    console.error(`[pm-backup] refused: ${message}`);
    process.exit(1);
  },
);

/** @fileoverview pm-v1 unlock — security tests (BE-OPB-5, t_ee73a91a;
 * ADR-008 A §3.2, §3.3, §4.3, C §8, AR-2).
 *
 * Test type: security (real Fastify server + migrated SQLite, with pass-through
 * spies on node:crypto).
 *
 * Covers:
 *   C8 / AC2 — the server runs no key derivation on the unlock path and never
 *     unwraps the vault key: the server crypto barrel offers no
 *     `unlockVaultKey`, `deriveVaultKey` or `registerMasterPassword` (removed by
 *     t_5702439c), and no source file under src/ references them,
 *     `burnDummyKdf`, or an Argon2 binding (static; any quoted specifier, so
 *     dynamic import, require and createRequire(…)(…) are caught too —
 *     t_03dc27f5; comments stripped by a literal-aware lexer, and the rule
 *     applied to src/ pinned by a positive control on a copy of src/ —
 *     t_7ae3fc03).
 *   AC1 — same computation shape whatever the outcome: one HMAC-SHA256 keyed
 *     with a 32-byte serverSalt + one timingSafeEqual over 32-byte values, for
 *     a wrong proof AND for an unknown account (random salt, random target);
 *     a locked account compares nothing (A §3.2 step 2).
 *   AR-2 — authProof never appears in the logs (whole capture since
 *     createServer, trace level), in any encoding.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import './test-env';
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as nodeCrypto from 'node:crypto';
import * as pmCrypto from '@password-manager/crypto';
import { eq } from 'drizzle-orm';
import { users } from '../../src/schema';
import { createTestServer, type TestServer } from '../helpers/test-server';
import { registerAccount, syntheticAccount, type PmV1TestAccount } from '../helpers/pm-v1-register';
import { codeOnly, forbiddenModuleRefs } from '../helpers/module-specifier-scan';
import { API_FORBIDDEN_MODULES } from '../helpers/server-derivation-rules';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const spied = {
    createHmac: vi.fn(actual.createHmac),
    timingSafeEqual: vi.fn(actual.timingSafeEqual),
    randomBytes: vi.fn(actual.randomBytes),
  };
  return { ...actual, ...spied, default: { ...actual, ...spied } };
});

// ADR-008 C §8: the server crypto barrel offers no derivation/unwrap function
// since t_5702439c (they used to be wrapped in pass-through spies here). Their
// absence from the barrel, plus the static src/ scan below, is the guard now.
const SERVER_KDF_NAMES = ['unlockVaultKey', 'deriveVaultKey', 'registerMasterPassword'] as const;

const createHmacSpy = vi.mocked(nodeCrypto.createHmac);
const timingSafeEqualSpy = vi.mocked(nodeCrypto.timingSafeEqual);
const randomBytesSpy = vi.mocked(nodeCrypto.randomBytes);

const wrongProof = () => nodeCrypto.randomBytes(32).toString('base64');

/** Static scan of every `.ts` file under `dir` (paths relative to `dir`): a
 * removed derivation name in code, or a quoted API_FORBIDDEN_MODULES specifier
 * in code. The guard runs it on src/; the positive control runs the SAME
 * function on a copy of src/ with real hits added, so the rule applied here is
 * pinned too, not only the helper (qa mutant H11 on t_03dc27f5, t_7ae3fc03). */
function scanSrcTree(dir: string): { files: string[]; offenders: string[] } {
  const files: string[] = [];
  const walk = (sub: string) => {
    for (const name of readdirSync(join(dir, sub)).sort()) {
      const rel = join(sub, name);
      if (statSync(join(dir, rel)).isDirectory()) walk(rel);
      else if (rel.endsWith('.ts')) files.push(rel);
    }
  };
  walk('');
  const offenders: string[] = [];
  for (const file of files) {
    // Code only: comments may name the removed functions to explain why.
    const source = readFileSync(join(dir, file), 'utf8');
    const code = codeOnly(source);
    if (/\b(unlockVaultKey|burnDummyKdf|deriveVaultKey|registerMasterPassword)\b/.test(code)) {
      offenders.push(`${file}: removed function`);
    }
    // Any quoted forbidden specifier: static/dynamic import, require,
    // createRequire(…)(…), a const holding the name… (t_03dc27f5, qa Q6b).
    for (const spec of forbiddenModuleRefs(source, API_FORBIDDEN_MODULES)) offenders.push(`${file}: '${spec}'`);
  }
  return { files, offenders };
}

/** Real hits appended to copies of src/ files for the positive control: one per
 * forbidden module, in the qa probe shapes B1 (`//` in a string), B2 (`/*` of a
 * glob string) and B3 (regex literal, as in src/auth/jwt.ts), plus a removed name. */
const CONTROL_PROBES: Readonly<Record<string, string>> = {
  [join('auth', 'change-password.ts')]:
    "\nconst qaSep = 'a//b'; export async function qaK() { return import('argon2'); } void qaSep;\n",
  [join('auth', 'unlock.ts')]:
    "\nexport const qaGlob = 'src/*';\nexport async function qaK() { return import('argon2-browser'); }\n/** end of qa probe */\n",
  [join('auth', 'jwt.ts')]:
    "\nexport const qaK = (s: string) => [s.replace(/\\//g, '_'), import('@password-manager/crypto/client')];\n",
  ['config.ts']: '\nexport const qaK = () => deriveVaultKey;\n',
};

describe('BE-OPB-5: unlock security (pm-v1)', () => {
  let t: TestServer;
  const logLines: string[] = [];
  let account: PmV1TestAccount;

  const unlock = (payload: object) => t.server.inject({ method: 'POST', url: '/auth/unlock', payload });
  const row = (a: PmV1TestAccount) => t.db.select().from(users).where(eq(users.email, a.email)).get()!;

  /** Run `fn` and return the calls each spy received during it. */
  async function observe(fn: () => Promise<unknown>) {
    const start = {
      hmac: createHmacSpy.mock.calls.length,
      tse: timingSafeEqualSpy.mock.calls.length,
      rnd: randomBytesSpy.mock.calls.length,
    };
    await fn();
    return {
      hmac: createHmacSpy.mock.calls.slice(start.hmac),
      tse: timingSafeEqualSpy.mock.calls.slice(start.tse),
      rnd: randomBytesSpy.mock.calls.slice(start.rnd),
    };
  }

  beforeAll(async () => {
    // Capture EVERY log line from server creation on (no reset later).
    t = await createTestServer('pm-opb5-sec-', {
      logger: { level: 'trace', stream: { write: (msg: string) => void logLines.push(msg) } },
    });
    account = syntheticAccount({ email: 'sec.opb5@example.test', username: 'secopb5' });
    await registerAccount(t.server, account);
  });

  afterAll(async () => {
    await t.close();
  });

  // ── C8: no server-side derivation, no unwrap ───────────────────────────────

  it('unlock runs with a server crypto barrel that offers no unlockVaultKey / deriveVaultKey / registerMasterPassword (success, wrong, unknown, locked)', async () => {
    for (const name of SERVER_KDF_NAMES) expect(Object.keys(pmCrypto)).not.toContain(name);
    const victim = syntheticAccount({ email: 'sec.victim@example.test', username: 'secvictim' });
    await registerAccount(t.server, victim);

    expect((await unlock(account.unlockBody())).statusCode).toBe(200);
    expect((await unlock({ identifier: account.email, authProof: wrongProof() })).statusCode).toBe(401);
    expect((await unlock({ identifier: 'nobody.sec@example.test', authProof: wrongProof() })).statusCode).toBe(401);
    for (let i = 0; i < 5; i++) await unlock({ identifier: victim.email, authProof: wrongProof() });
    expect((await unlock(victim.unlockBody())).statusCode).toBe(401);
    expect((await unlock(account.unlockBody())).statusCode).toBe(200);
  });

  it('static: no src/ file references unlockVaultKey, burnDummyKdf, deriveVaultKey, registerMasterPassword or an Argon2 binding', () => {
    const srcDir = join(import.meta.dirname, '../../src');
    const { files, offenders } = scanSrcTree(srcDir);
    expect(files.length).toBeGreaterThan(10);
    expect(files).toContain(join('auth', 'unlock.ts'));
    expect(offenders).toEqual([]);
  });

  it('static, positive control: the same scan on a copy of src/ with real hits reports each one (t_7ae3fc03)', () => {
    const srcDir = join(import.meta.dirname, '../../src');
    const tmp = mkdtempSync(join(tmpdir(), 'pm-api-scan-'));
    try {
      cpSync(srcDir, tmp, { recursive: true });
      for (const [file, probe] of Object.entries(CONTROL_PROBES)) {
        expect(statSync(join(tmp, file)).isFile()).toBe(true);
        appendFileSync(join(tmp, file), probe);
      }
      const { files, offenders } = scanSrcTree(tmp);
      expect(files).toEqual(scanSrcTree(srcDir).files);
      expect(offenders.sort()).toEqual(
        [
          `${join('auth', 'change-password.ts')}: 'argon2'`,
          `${join('auth', 'jwt.ts')}: '@password-manager/crypto/client'`,
          `${join('auth', 'unlock.ts')}: 'argon2-browser'`,
          `${join('config.ts')}: removed function`,
        ].sort(),
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  // ── AC1: same computation shape ────────────────────────────────────────────

  it('wrong proof: one HMAC-SHA256 keyed with the stored serverSalt, one timingSafeEqual against verifierHash', async () => {
    const stored = row(account);
    const proof = wrongProof();
    const calls = await observe(() => unlock({ identifier: account.email, authProof: proof }));
    expect(calls.rnd).toHaveLength(0);
    expect(calls.hmac).toHaveLength(1);
    expect(calls.hmac[0]![0]).toBe('sha256');
    expect(Buffer.from(calls.hmac[0]![1] as Buffer).equals(stored.serverSalt)).toBe(true);
    expect(calls.tse).toHaveLength(1);
    const [a, b] = calls.tse[0]! as unknown as [Buffer, Buffer];
    expect(a.length).toBe(32);
    expect(b.length).toBe(32);
    expect(Buffer.from(b).equals(stored.verifierHash)).toBe(true);
    // Reset the counter.
    expect((await unlock(account.unlockBody())).statusCode).toBe(200);
  });

  it('unknown account: one HMAC-SHA256 with a random 32-byte salt, one timingSafeEqual against a random 32-byte target', async () => {
    const storedSalts = t.db.select().from(users).all().map((u) => u.serverSalt);
    const storedHashes = t.db.select().from(users).all().map((u) => u.verifierHash);
    const proof = wrongProof();
    const calls = await observe(() => unlock({ identifier: 'ghost.sec@example.test', authProof: proof }));
    expect(calls.hmac).toHaveLength(1);
    expect(calls.hmac[0]![0]).toBe('sha256');
    const key = Buffer.from(calls.hmac[0]![1] as Buffer);
    expect(key.length).toBe(32);
    expect(storedSalts.some((s) => s.equals(key))).toBe(false);
    expect(calls.tse).toHaveLength(1);
    const [a, b] = calls.tse[0]! as unknown as [Buffer, Buffer];
    expect(a.length).toBe(32);
    expect(b.length).toBe(32);
    expect(storedHashes.some((h) => h.equals(Buffer.from(b)))).toBe(false);
    // Fresh randomness for both (salt + target), per request, and nothing else.
    expect(calls.rnd.map((c) => c[0])).toEqual([32, 32]);
  });

  it('unknown account: the random salt and target differ on every request', async () => {
    const first = await observe(() => unlock({ identifier: 'ghost2.sec@example.test', authProof: wrongProof() }));
    const second = await observe(() => unlock({ identifier: 'ghost2.sec@example.test', authProof: wrongProof() }));
    const k1 = Buffer.from(first.hmac[0]![1] as Buffer);
    const k2 = Buffer.from(second.hmac[0]![1] as Buffer);
    expect(k1.equals(k2)).toBe(false);
    const t1 = Buffer.from((first.tse[0]! as unknown as Buffer[])[1]!);
    const t2 = Buffer.from((second.tse[0]! as unknown as Buffer[])[1]!);
    expect(t1.equals(t2)).toBe(false);
  });

  it('locked account: nothing is compared (A §3.2 step 2)', async () => {
    const locked = syntheticAccount({ email: 'sec.locked@example.test', username: 'seclocked' });
    await registerAccount(t.server, locked);
    for (let i = 0; i < 5; i++) await unlock({ identifier: locked.email, authProof: wrongProof() });
    const calls = await observe(() => unlock(locked.unlockBody()));
    expect(calls.tse).toHaveLength(0);
    expect(calls.hmac).toHaveLength(0);
  });

  it('success: the proof HMAC is keyed with the stored serverSalt and compared once', async () => {
    const stored = row(account);
    const calls = await observe(() => unlock(account.unlockBody()));
    expect(calls.tse).toHaveLength(1);
    expect(Buffer.from(calls.hmac[0]![1] as Buffer).equals(stored.serverSalt)).toBe(true);
  });

  // ── AR-2: logs ─────────────────────────────────────────────────────────────

  it('authProof never reaches the logs, in any encoding (whole capture since createServer)', async () => {
    const proofs = [account.authProof];
    await unlock(account.unlockBody());
    const wrong = wrongProof();
    proofs.push(wrong);
    await unlock({ identifier: account.email, authProof: wrong });
    const ghost = wrongProof();
    proofs.push(ghost);
    await unlock({ identifier: 'ghost3.sec@example.test', authProof: ghost });
    // 400 paths too: a wrong-size proof and a forbidden field next to a proof.
    const short = nodeCrypto.randomBytes(31).toString('base64');
    proofs.push(short);
    await unlock({ identifier: account.email, authProof: short });
    const withPw = wrongProof();
    proofs.push(withPw);
    await unlock({ identifier: account.email, authProof: withPw, masterPassword: 'synthetic phrase sec' });

    expect(logLines.length).toBeGreaterThan(0);
    const all = logLines.join('\n');
    for (const p of proofs) {
      const bytes = Buffer.from(p, 'base64');
      expect(all).not.toContain(p);
      expect(all).not.toContain(bytes.toString('hex'));
      expect(all).not.toContain(bytes.toString('base64url'));
    }
    expect(all).not.toContain('synthetic phrase sec');
  });
});

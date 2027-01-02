/** @fileoverview ADR-008 C §13 — refresh token reuse detection (t_b2f8021e,
 * security review t_72879f5b, checklist AUTH-10).
 *
 * Test type: integration (real Fastify server on a migrated temp SQLite file,
 * every pino line captured at level trace) + unit (purge sweep on crafted rows).
 *
 * ADR-008 C §13 tests:
 *   T1 a replay revokes the session and its access token;
 *   T2 the replay's 401 body is byte-identical to the body for an unknown token;
 *   T3 the event is logged without secrets, and other sessions keep working;
 *   T4 records are purged at session end (replay, lock, expiry, inactivity);
 *   T5 a mutant that skips the revocation turns T1 red (see the mutants script
 *      in tests/evidence/t_b2f8021e/).
 * Plus: a token never issued, or from an already ended session → plain 401, no
 * event; two concurrent refreshes with one token → one 200 and the family is
 * revoked (the "lost reply counts as a replay" rule); migration 0006 binds the
 * current token of each existing session.
 *
 * AR-4: synthetic accounts and tokens only.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as schema from '../../src/schema';
import { hashRefreshToken, generateRefreshToken } from '../../src/auth/jwt';
import { purgeEndedSessionRecords } from '../../src/auth/session-revoke';
import { config } from '../../src/config';
import { createTestServer, type TestServer } from '../helpers/test-server';
import { registerAccount, syntheticAccount, unlockAccount, type PmV1TestAccount } from '../helpers/pm-v1-register';
import { openTestSqlite } from '../helpers/test-sqlite';

const REUSE_EVENT = 'refresh_token_reuse';
const CLIENT_IP = '192.0.2.77';

/** Every log line the server writes (pino JSON, level trace), since createServer. */
const logLines: string[] = [];

let t: TestServer;
let seq = 0;

function newAccount(): PmV1TestAccount {
  seq += 1;
  return syntheticAccount({ email: `reuse.${seq}@example.test`, username: `reuse${seq}` });
}

async function unlockedUser() {
  const account = newAccount();
  const { id: userId, email } = await registerAccount(t.server, account);
  return { account, userId, email };
}

function refresh(refreshToken: string) {
  return t.server.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken }, remoteAddress: CLIENT_IP });
}

async function rotate(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
  const res = await refresh(refreshToken);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

function sessionIdOf(refreshToken: string): string {
  const row = t.db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(eq(schema.sessions.refreshTokenHash, hashRefreshToken(refreshToken)))
    .get();
  if (!row) throw new Error('no session holds this token');
  return row.id;
}

function sessionRow(id: string) {
  return t.db.select().from(schema.sessions).where(eq(schema.sessions.id, id)).get()!;
}

function tokenRowsOf(sessionId: string) {
  return t.db.select().from(schema.refreshTokens).where(eq(schema.refreshTokens.sessionId, sessionId)).all();
}

function reuseEvents(): Array<Record<string, unknown>> {
  return logLines
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((e) => e.securityEvent === REUSE_EVENT);
}

function statusWith(accessToken: string) {
  return t.server.inject({ method: 'GET', url: '/auth/status', headers: { authorization: `Bearer ${accessToken}` } });
}

function resourcesWith(accessToken: string) {
  return t.server.inject({ method: 'GET', url: '/api/v1/resources', headers: { authorization: `Bearer ${accessToken}` } });
}

beforeAll(async () => {
  t = await createTestServer('pm-t_b2f8021e-', {
    logger: { level: 'trace', stream: { write: (msg: string) => void logLines.push(msg) } },
  });
});

afterAll(async () => {
  await t.close();
});

describe('ADR-008 C §13 — replay of a replaced refresh token', () => {
  it('T1: a replay revokes the session: its refresh token and its access tokens stop working', async () => {
    const { account, email } = await unlockedUser();
    const u = await unlockAccount(t.server, account, email);
    const r2 = await rotate(u.refreshToken);
    const sid = sessionIdOf(r2.refreshToken);

    // Before the replay: both access tokens of the session work.
    expect((await statusWith(u.accessToken)).statusCode).toBe(200);
    expect((await resourcesWith(r2.accessToken)).statusCode).toBe(200);

    const replay = await refresh(u.refreshToken);
    expect(replay.statusCode).toBe(401);

    // The whole family is dead: current refresh token, every access token.
    expect((await refresh(r2.refreshToken)).statusCode).toBe(401);
    expect((await statusWith(u.accessToken)).statusCode).toBe(401);
    expect((await statusWith(r2.accessToken)).statusCode).toBe(401);
    expect((await resourcesWith(r2.accessToken)).statusCode).toBe(401);
    const s = sessionRow(sid);
    expect(s.deletedAt).not.toBeNull();
  });

  it('T1: the QA probe P2 sequence — unlock → refresh(R1)=200 → refresh(R1)=401 → refresh(R2)=401', async () => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    expect((await refresh(r1)).statusCode).toBe(401);
    expect((await refresh(r2)).statusCode).toBe(401);
  });

  it('T1: replaying any older token of the chain (not only the last replaced one) revokes the family', async () => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    const r3 = await rotate(r2);
    const r4 = await rotate(r3.refreshToken);
    expect((await refresh(r1)).statusCode).toBe(401);
    expect((await refresh(r4.refreshToken)).statusCode).toBe(401);
    expect((await statusWith(r4.accessToken)).statusCode).toBe(401);
  });

  it('T2: the replay 401 is byte-identical to the 401 of a never-issued token, not the "revoked or expired" body', async () => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;
    await rotate(r1);

    const replay = await refresh(r1);
    const unknown = await refresh(generateRefreshToken(0));

    expect(replay.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(replay.rawPayload.equals(unknown.rawPayload)).toBe(true);
    expect(replay.headers['content-type']).toBe(unknown.headers['content-type']);
    expect(replay.json()).toEqual({ error: 'Unauthorized', message: 'Invalid refresh token' });
    expect(replay.body).not.toContain('revoked');
  });

  it('T3: one warn event with the session id and client IP — no token, no hash, nothing secret in any log line', async () => {
    const { account, email } = await unlockedUser();
    const u = await unlockAccount(t.server, account, email);
    const r2 = await rotate(u.refreshToken);
    const sid = sessionIdOf(r2.refreshToken);
    const before = reuseEvents().length;

    expect((await refresh(u.refreshToken)).statusCode).toBe(401);

    const events = reuseEvents().slice(before);
    expect(events).toHaveLength(1);
    const { level, sessionId, ip } = events[0];
    expect({ level, sessionId, ip }).toEqual({ level: 40, sessionId: sid, ip: CLIENT_IP });

    // The whole capture since createServer(): no token and no hash of one.
    const captured = logLines.join('\n');
    for (const secret of [
      u.refreshToken, r2.refreshToken, u.accessToken, r2.accessToken,
      hashRefreshToken(u.refreshToken), hashRefreshToken(r2.refreshToken),
      account.authProof,
    ]) {
      expect(captured).not.toContain(secret);
    }
  });

  it('T3: other sessions of the same user keep working after a replay in one of them', async () => {
    const { account, email } = await unlockedUser();
    const a = await unlockAccount(t.server, account, email);
    const b = await unlockAccount(t.server, account, email);
    await rotate(a.refreshToken);

    expect((await refresh(a.refreshToken)).statusCode).toBe(401); // replay in A

    expect((await statusWith(b.accessToken)).statusCode).toBe(200);
    const b2 = await rotate(b.refreshToken);
    expect((await resourcesWith(b2.accessToken)).statusCode).toBe(200);
  });

  it('never-issued token, token of a locked session, a second replay: plain 401 and no event', async () => {
    const { account, email } = await unlockedUser();
    const u = await unlockAccount(t.server, account, email);
    const r2 = await rotate(u.refreshToken);
    const before = reuseEvents().length;

    // Never issued.
    expect((await refresh(generateRefreshToken(0))).statusCode).toBe(401);
    expect(reuseEvents()).toHaveLength(before);

    // Session ended by a lock: its replaced token is no longer a replay.
    const lock = await t.server.inject({
      method: 'POST', url: '/auth/lock', headers: { authorization: `Bearer ${r2.accessToken}` },
    });
    expect(lock.statusCode).toBe(200);
    const afterLock = await refresh(u.refreshToken);
    expect(afterLock.statusCode).toBe(401);
    expect(afterLock.json()).toEqual({ error: 'Unauthorized', message: 'Invalid refresh token' });
    expect((await refresh(r2.refreshToken)).statusCode).toBe(401);
    expect(reuseEvents()).toHaveLength(before);
  });

  it('a second replay after the revocation logs nothing more', async () => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;
    await rotate(r1);
    const before = reuseEvents().length;
    expect((await refresh(r1)).statusCode).toBe(401);
    expect((await refresh(r1)).statusCode).toBe(401);
    expect(reuseEvents()).toHaveLength(before + 1);
  });

  it('two concurrent refreshes with the same token: one 200, one 401, and the family is revoked (lost reply = replay)', async () => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;

    const [x, y] = await Promise.all([refresh(r1), refresh(r1)]);
    const codes = [x.statusCode, y.statusCode].sort();
    expect(codes).toEqual([200, 401]);

    const winner = (x.statusCode === 200 ? x : y).json() as { accessToken: string; refreshToken: string };
    expect((await refresh(winner.refreshToken)).statusCode).toBe(401);
    expect((await statusWith(winner.accessToken)).statusCode).toBe(401);
  });
});

describe('ADR-008 C §13 — records of replaced tokens', () => {
  it('unlock binds the new session\'s refresh token row to the session', async () => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;
    const row = t.db.select().from(schema.refreshTokens)
      .where(eq(schema.refreshTokens.tokenHash, hashRefreshToken(r1))).get()!;
    expect(row.sessionId).toBe(sessionIdOf(r1));
    expect(row.revokedAt).toBeNull();
  });

  it('each rotation keeps the replaced token bound to its session (hash only), the current one stays unrevoked', async () => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    const r3 = (await rotate(r2)).refreshToken;
    const sid = sessionIdOf(r3);

    const rows = tokenRowsOf(sid);
    expect(rows.map((r) => r.tokenHash).sort()).toEqual([r1, r2, r3].map(hashRefreshToken).sort());
    for (const r of rows) {
      expect(r.revokedAt === null).toBe(r.tokenHash === hashRefreshToken(r3));
      expect(JSON.stringify(r)).not.toContain(r1);
    }
  });

  it('T4: records are purged when a replay revokes the session', async () => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    const r3 = (await rotate(r2)).refreshToken;
    const sid = sessionIdOf(r3);
    expect(tokenRowsOf(sid)).toHaveLength(3);

    await refresh(r1);

    // Only the current token's row is left, revoked.
    const rows = tokenRowsOf(sid);
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(hashRefreshToken(r3));
    expect(rows[0].revokedAt).not.toBeNull();
  });

  it('T4: records are purged when the session is locked', async () => {
    const { account, email } = await unlockedUser();
    const u = await unlockAccount(t.server, account, email);
    const r2 = await rotate(u.refreshToken);
    const r3 = await rotate(r2.refreshToken);
    const sid = sessionIdOf(r3.refreshToken);
    expect(tokenRowsOf(sid)).toHaveLength(3);

    const lock = await t.server.inject({
      method: 'POST', url: '/auth/lock', headers: { authorization: `Bearer ${r3.accessToken}` },
    });
    expect(lock.statusCode).toBe(200);

    const rows = tokenRowsOf(sid);
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(hashRefreshToken(r3.refreshToken));
    expect(rows[0].revokedAt).not.toBeNull();
    expect(sessionRow(sid).deletedAt).not.toBeNull();
  });

  it.each([
    ['expired', (id: string) => ({ expiresAt: new Date(Date.now() - 60_000), id })],
    ['idle past auto-lock', (id: string) => ({ lastUsedAt: new Date(Date.now() - config.autoLockTimeoutMs - 60_000), id })],
  ])('T4: records of an %s session are purged by the next unlock; its current-token row is kept', async (_label, patchOf) => {
    const { account, email } = await unlockedUser();
    const r1 = (await unlockAccount(t.server, account, email)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    const r3 = (await rotate(r2)).refreshToken;
    const sid = sessionIdOf(r3);
    const { id, ...set } = patchOf(sid);
    t.db.update(schema.sessions).set(set).where(eq(schema.sessions.id, id)).run();
    expect(tokenRowsOf(sid)).toHaveLength(3);

    await unlockAccount(t.server, account, email); // any unlock sweeps

    const rows = tokenRowsOf(sid);
    expect(rows.map((r) => r.tokenHash)).toEqual([hashRefreshToken(r3)]);
    // An ended session's replaced token is no replay: plain 401, no event.
    const before = reuseEvents().length;
    expect((await refresh(r1)).statusCode).toBe(401);
    expect(reuseEvents()).toHaveLength(before);
  });

  it('T4: a refresh also sweeps ended sessions, and never touches live ones', async () => {
    const { account, email } = await unlockedUser();
    const dead = (await unlockAccount(t.server, account, email)).refreshToken;
    const deadCur = (await rotate(dead)).refreshToken;
    const deadSid = sessionIdOf(deadCur);
    const live = (await unlockAccount(t.server, account, email)).refreshToken;

    // The session ends AFTER the last unlock, so only the refresh can sweep it.
    t.db.update(schema.sessions).set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.sessions.id, deadSid)).run();
    expect(tokenRowsOf(deadSid)).toHaveLength(2);

    const liveCur = (await rotate(live)).refreshToken; // this refresh sweeps
    const liveSid = sessionIdOf(liveCur);

    expect(tokenRowsOf(deadSid).map((r) => r.tokenHash)).toEqual([hashRefreshToken(deadCur)]);
    expect(tokenRowsOf(liveSid)).toHaveLength(2);
  });
});

describe('ADR-008 C §13 — purgeEndedSessionRecords (unit, crafted rows)', () => {
  let userId: string;

  beforeEach(async () => {
    ({ userId } = await unlockedUser());
  });

  function craftSession(over: Partial<typeof schema.sessions.$inferInsert>, replaced: number) {
    const now = new Date();
    const id = randomUUID();
    const current = `cur-${id}`;
    t.db.insert(schema.sessions).values({
      id, userId, refreshTokenHash: current, expiresAt: new Date(now.getTime() + 86_400_000),
      lastUsedAt: now, createdAt: now, updatedAt: now, ...over,
    }).run();
    const row = (tokenHash: string, revokedAt: Date | null) => ({
      id: randomUUID(), userId, sessionId: id, tokenHash, issuedAt: now,
      expiresAt: new Date(now.getTime() + 86_400_000), revokedAt, createdAt: now, updatedAt: now,
    });
    t.db.insert(schema.refreshTokens).values(row(current, over.deletedAt ?? null)).run();
    for (let i = 0; i < replaced; i++) t.db.insert(schema.refreshTokens).values(row(`old-${i}-${id}`, now)).run();
    return id;
  }

  it('deletes replaced rows of deleted / expired / idle sessions only; keeps current rows and live sessions', () => {
    const now = new Date();
    const live = craftSession({}, 2);
    const deleted = craftSession({ deletedAt: now }, 2);
    const expired = craftSession({ expiresAt: new Date(now.getTime() - 1000) }, 2);
    const idle = craftSession({ lastUsedAt: new Date(now.getTime() - config.autoLockTimeoutMs - 5000) }, 2);
    const neverUsed = craftSession({ lastUsedAt: null }, 1);

    const n = t.db.transaction((tx) => purgeEndedSessionRecords(tx, now, config.autoLockTimeoutMs));

    expect(n).toBeGreaterThanOrEqual(6);
    expect(tokenRowsOf(live)).toHaveLength(3);
    expect(tokenRowsOf(neverUsed)).toHaveLength(2);
    for (const sid of [deleted, expired, idle]) {
      expect(tokenRowsOf(sid).map((r) => r.tokenHash)).toEqual([`cur-${sid}`]);
    }
    // Idempotent.
    expect(t.db.transaction((tx) => purgeEndedSessionRecords(tx, now, config.autoLockTimeoutMs))).toBe(0);
  });

  it('a session idle for just under the auto-lock timeout is live', () => {
    const now = new Date();
    const almost = craftSession({ lastUsedAt: new Date(now.getTime() - config.autoLockTimeoutMs + 5000) }, 2);
    t.db.transaction((tx) => purgeEndedSessionRecords(tx, now, config.autoLockTimeoutMs));
    expect(tokenRowsOf(almost)).toHaveLength(3);
  });
});

describe('migration 0006 — existing sessions', () => {
  it('binds each live session\'s current token to its session; unbound rows stay NULL', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-t_b2f8021e-mig-'));
    try {
      const migrations = join(import.meta.dirname, '..', '..', 'migrations');
      const prev = join(dir, 'migrations-prev');
      cpSync(migrations, prev, { recursive: true });
      const jp = join(prev, 'meta', '_journal.json');
      const j = JSON.parse(readFileSync(jp, 'utf8')) as { entries: Array<{ tag: string }> };
      expect(j.entries.at(-1)!.tag).toBe('0006_refresh_token_session');
      j.entries.pop();
      rmSync(join(prev, '0006_refresh_token_session.sql'));
      writeFileSync(jp, JSON.stringify(j));

      const sql = openTestSqlite(join(dir, 'pm.db'));
      try {
        migrate(drizzle(sql), { migrationsFolder: prev });
        const now = Math.floor(Date.now() / 1000);
        const uid = randomUUID();
        sql.prepare(`INSERT INTO users (id, email, username, salt, kdf_params, vault_key_encrypted, vault_key_iv,
            vault_key_tag, verifier_secret, server_salt, verifier_hash, created_at, updated_at)
          VALUES (?, 'mig@example.test', 'mig', x'00', '{}', x'00', x'00', x'00', x'00', x'00', x'00', ?, ?)`).run(uid, now, now);
        const sid = randomUUID();
        sql.prepare(`INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, last_used_at, created_at, updated_at)
          VALUES (?, ?, 'h-current', ?, ?, ?, ?)`).run(sid, uid, now + 86400, now, now, now);
        const ins = sql.prepare(`INSERT INTO refresh_tokens (id, user_id, token_hash, issued_at, expires_at, revoked_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        ins.run(randomUUID(), uid, 'h-current', now, now + 86400, null, now, now);
        ins.run(randomUUID(), uid, 'h-old', now, now + 86400, now, now, now);

        migrate(drizzle(sql), { migrationsFolder: migrations });

        const rows = sql.prepare('SELECT token_hash, session_id FROM refresh_tokens ORDER BY token_hash').all();
        expect(rows).toEqual([
          { token_hash: 'h-current', session_id: sid },
          { token_hash: 'h-old', session_id: null },
        ]);
      } finally {
        sql.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the new column is a foreign key to sessions with ON DELETE CASCADE, and indexed', () => {
    const rows = t.db.$client.prepare("SELECT * FROM pragma_foreign_key_list('refresh_tokens') WHERE \"from\" = 'session_id'").all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ table: 'sessions', to: 'id', on_delete: 'CASCADE' });
    const idx = t.db.$client.prepare("SELECT name FROM pragma_index_list('refresh_tokens')").all() as Array<{ name: string }>;
    expect(idx.map((i) => i.name)).toContain('idx_refresh_tokens_session_id');
  });
});

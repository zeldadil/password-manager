/** @fileoverview t_f1a078ba — ADR-008 C §12 identifier hygiene, integration
 * level: real Fastify server + migrated SQLite file, over HTTP.
 *
 *   AC1 — POST /auth/register trims email and username, stores both in
 *         lowercase, refuses a username containing '@' (400 /username) and an
 *         email over 254 characters (400 /email); vaultKeyEncrypted is 32 bytes.
 *   AC2 — the lookup is unchanged (architect correction of the card, qa
 *         condition): prelogin and unlock trim and lowercase the WHOLE
 *         identifier, so `Victim@Example.test` and a capitalised username find
 *         the stored account.
 *   AC3 — non-collision: the username `a@b.test` is refused, and the owner of
 *         the email `a@b.test` keeps resolving to their own record.
 *
 * Synthetic data only (AR-4): `.test` domains, random bytes, RFC 5737 IPs.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './test-env';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { users } from '../../src/schema';
import { createTestServer, type TestServer } from '../helpers/test-server';
import { syntheticAccount, syntheticRegisterBody, type PmV1RegisterBody } from '../helpers/pm-v1-register';

let t: TestServer;
let seq = 0;
let ipSeq = 0;

/** A fresh RFC 5737 client address, so tests never share a prelogin window. */
const freshIp = () => `198.51.100.${++ipSeq}`;

const register = (payload: unknown) =>
  t.server.inject({ method: 'POST', url: '/auth/register', payload: payload as object });

const prelogin = (identifier: string, ip = freshIp()) =>
  t.server.inject({ method: 'POST', url: '/auth/prelogin', payload: { identifier }, remoteAddress: ip });

const unlock = (identifier: string, authProof: string) =>
  t.server.inject({ method: 'POST', url: '/auth/unlock', payload: { identifier, authProof } });

const rowByEmail = (email: string) => t.db.select().from(users).where(eq(users.email, email)).get();
const userCount = () => t.db.select().from(users).all().length;

/** The prelogin pair of a register body (destructured: no field copy). */
const params = ({ salt, verifierSecret }: PmV1RegisterBody) => ({ salt, verifierSecret });

function errorField(res: Awaited<ReturnType<typeof register>>): string | undefined {
  return (res.json() as { body?: { errors?: Array<{ field: string }> } }).body?.errors?.[0]?.field;
}

/** An address of exactly `n` characters: 64-char local part, `.test` domain. */
function emailOfLength(n: number, tag: string): string {
  const local = `${tag}${'a'.repeat(64 - tag.length)}`;
  const label = 'b'.repeat(n - local.length - 1 - '.test'.length);
  return `${local}@${label}.test`;
}

beforeAll(async () => {
  t = await createTestServer('pm-c12-hygiene-');
});

afterAll(async () => {
  await t.close();
});

describe('AC1: registration trims, lowercases and validates the identities', () => {
  it('padded mixed-case email and username → 201, stored and replied trimmed + lowercase', async () => {
    const n = ++seq;
    const body = syntheticRegisterBody({ email: `  Victim${n}@Example.TEST \t`, username: `\tBobHyg${n}  ` });
    const res = await register(body);

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ email: `victim${n}@example.test`, username: `bobhyg${n}` });
    const row = rowByEmail(`victim${n}@example.test`);
    expect(row).toBeDefined();
    expect(row!.username).toBe(`bobhyg${n}`);
  });

  it('409 for a duplicate that differs only by surrounding whitespace and case', async () => {
    const n = ++seq;
    expect((await register(syntheticRegisterBody({ email: `dup${n}@example.test`, username: `dupuser${n}` }))).statusCode).toBe(201);
    const before = userCount();

    const email = await register(syntheticRegisterBody({ email: ` DUP${n}@example.test `, username: `other${n}` }));
    expect(email.statusCode).toBe(409);
    const username = await register(syntheticRegisterBody({ email: `other${n}@example.test`, username: ` DupUser${n} ` }));
    expect(username.statusCode).toBe(409);
    expect(userCount()).toBe(before);
  });

  it("400 /username for a username containing '@'; nothing written", async () => {
    const n = ++seq;
    const before = userCount();
    for (const username of [`at${n}@example.test`, `  someone${n}@  `, `@lead${n}`]) {
      const res = await register(syntheticRegisterBody({ email: `atcase${n}@example.test`, username }));
      expect(res.statusCode, username).toBe(400);
      expect(errorField(res), username).toBe('/username');
      expect(res.body.includes(username.trim()), username).toBe(false);
    }
    expect(userCount()).toBe(before);
  });

  it('email of 255 characters → 400 /email, nothing written; 254 → 201', async () => {
    const n = ++seq;
    const before = userCount();
    const tooLong = await register(syntheticRegisterBody({ email: emailOfLength(255, `l${n}x`), username: `long${n}` }));
    expect(tooLong.statusCode).toBe(400);
    expect(errorField(tooLong)).toBe('/email');
    expect(userCount()).toBe(before);

    const email = emailOfLength(254, `m${n}x`);
    expect(email).toHaveLength(254);
    const ok = await register(syntheticRegisterBody({ email: ` ${email.toUpperCase()} `, username: `long${n}` }));
    expect(ok.statusCode).toBe(201);
    expect(rowByEmail(email)).toBeDefined();
  });

  it.each([31, 33])('vaultKeyEncrypted of %i bytes → 400 /vaultKeyEncrypted, nothing written', async (size) => {
    const n = ++seq;
    const before = userCount();
    const res = await register(
      syntheticRegisterBody(
        { email: `vk${n}@example.test`, username: `vkuser${n}` },
        { vaultKeyEncrypted: randomBytes(size).toString('base64') },
      ),
    );
    expect(res.statusCode).toBe(400);
    expect(errorField(res)).toBe('/vaultKeyEncrypted');
    expect(userCount()).toBe(before);
  });
});

describe('AC2: the lookup trims and lowercases the whole identifier (unchanged, A §3.1.1)', () => {
  it('Victim@Example.test finds the account registered as victim@example.test (prelogin + unlock)', async () => {
    const n = ++seq;
    const account = syntheticAccount({ email: `victim${n}@example.test`, username: `victimuser${n}` });
    expect((await register(account.registerBody)).statusCode).toBe(201);

    for (const identifier of [`Victim${n}@Example.test`, ` VICTIM${n}@EXAMPLE.TEST\t`, `victim${n}@example.test`]) {
      const pre = await prelogin(identifier);
      expect(pre.statusCode, identifier).toBe(200);
      expect(pre.json(), identifier).toMatchObject(params(account.registerBody));
      expect((await unlock(identifier, account.authProof)).statusCode, identifier).toBe(200);
    }
  });

  it("a username typed with capitals is found: register 'Bob…' → stored 'bob…'; 'BOB…' and 'bob…' give the same real parameters", async () => {
    const n = ++seq;
    const account = syntheticAccount({ email: `bob${n}@example.test`, username: `Bob${n}x` });
    expect((await register(account.registerBody)).statusCode).toBe(201);
    expect(rowByEmail(`bob${n}@example.test`)!.username).toBe(`bob${n}x`);

    const replies = [];
    for (const identifier of [`BOB${n}X`, `bob${n}x`, `  Bob${n}x `]) {
      const pre = await prelogin(identifier);
      expect(pre.statusCode, identifier).toBe(200);
      replies.push(pre.json());
      expect((await unlock(identifier, account.authProof)).statusCode, identifier).toBe(200);
    }
    expect(replies[0]).toMatchObject(params(account.registerBody));
    expect(replies[1]).toEqual(replies[0]);
    expect(replies[2]).toEqual(replies[0]);
  });
});

describe("AC3: non-collision — the username 'a@b.test' is refused", () => {
  it("the owner of the email a@b.test keeps their record; a username 'a@b.test' cannot be registered", async () => {
    const owner = syntheticAccount({ email: 'a@b.test', username: 'abowner' });
    expect((await register(owner.registerBody)).statusCode).toBe(201);
    const before = userCount();

    for (const username of ['a@b.test', 'A@B.TEST', ' a@b.test ']) {
      const squat = await register(syntheticRegisterBody({ email: `squat${++seq}@example.test`, username }));
      expect(squat.statusCode, username).toBe(400);
      expect(errorField(squat), username).toBe('/username');
    }
    expect(userCount()).toBe(before);
    expect(t.db.select().from(users).where(eq(users.username, 'a@b.test')).get()).toBeUndefined();

    const pre = await prelogin('A@b.test');
    expect(pre.json()).toMatchObject(params(owner.registerBody));
    expect((await unlock('a@b.test', owner.authProof)).statusCode).toBe(200);
  });
});

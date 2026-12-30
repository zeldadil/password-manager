/** @fileoverview AR-2 on the 400 paths of the proof-carrying auth routes
 * (t_85fbdb70, QA probe P2 of PR #186).
 *
 * The proofs (`authProof` at register/unlock, `oldAuthProof`/`newAuthProof` at
 * change-password) must be gone from `request.body` before ANY later stage of
 * the request lifecycle (error handler, onSend, onResponse) runs — not only
 * when the handler itself rejects the body. Three 400 sources per route:
 *   - preValidation: a forbidden / unknown field (e.g. `newPassword`);
 *   - Fastify schema: a `required` field missing (the handler never runs);
 *   - handler: the strict body validator (wrong byte length).
 * Two probes record the keys of `request.body` for each request:
 *   - error-handler stage: the app's ADR-004 error handler, wrapped by a
 *     recorder (the earliest stage after the route's onError hooks; kills a
 *     strip moved to onSend/onResponse, QA r1 mutant QM8);
 *   - onResponse stage: a root onResponse hook (the last stage).
 * Non-proof keys of the same body must still be visible at both stages: that
 * proves each probe sees the real body (negative control of the probe itself).
 *
 * Synthetic random bytes only (the server only HMACs the proofs).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './test-env';
import { randomBytes } from 'node:crypto';
import { createTestServer, type TestServer } from '../helpers/test-server';
import { syntheticAccount, syntheticChange, registerAccount, type PmV1TestAccount } from '../helpers/pm-v1-register';

const PROOF_KEYS = ['authProof', 'oldAuthProof', 'newAuthProof'];
const b64 = (n: number) => randomBytes(n).toString('base64');

describe('t_85fbdb70: proofs are stripped from request.body before any 400 response', () => {
  let t: TestServer;
  let account: PmV1TestAccount;
  const seen = new Map<string, string[]>();
  const seenAtErrorHandler = new Map<string, string[]>();
  let n = 0;

  beforeAll(async () => {
    t = await createTestServer('pm-85fb-strip-', { logger: false }, (server) => {
      // Error-handler stage (QA r1, mutant QM8 onError → onSend): wrap the
      // app's own ADR-004 error handler so the 400 envelope is unchanged, and
      // record the body keys at the moment the error handler starts building
      // the response. onSend/onResponse run AFTER this, so a strip moved to a
      // later hook passes the onResponse probe but fails this one.
      const appErrorHandler = server.errorHandler;
      server.setErrorHandler(function recordingErrorHandler(error, request, reply) {
        const probe = request.headers['x-probe'];
        const body = request.body;
        if (typeof probe === 'string') {
          seenAtErrorHandler.set(probe, body && typeof body === 'object' ? Object.keys(body).sort() : []);
        }
        return appErrorHandler.call(this, error, request, reply);
      });
      server.addHook('onResponse', async (request) => {
        const probe = request.headers['x-probe'];
        const body = request.body;
        if (typeof probe === 'string') {
          seen.set(probe, body && typeof body === 'object' ? Object.keys(body).sort() : []);
        }
      });
    });
    account = syntheticAccount({ email: 'strip.85fb@example.test', username: 'strip85fb' });
    await registerAccount(t.server, account);
  });

  afterAll(async () => {
    await t.close();
  });

  async function post(url: string, payload: Record<string, unknown>) {
    n += 1;
    const probe = `p${n}`;
    const res = await t.server.inject({ method: 'POST', url, payload, headers: { 'x-probe': probe } });
    return { res, keys: seen.get(probe), errorHandlerKeys: seenAtErrorHandler.get(probe) };
  }

  const registerBody = (): Record<string, unknown> => {
    n += 1;
    return { ...syntheticAccount({ email: `reg${n}.85fb@example.test`, username: `reg${n}85fb` }).registerBody };
  };
  const unlockBody = (): Record<string, unknown> => ({ ...account.unlockBody() });
  const changeBody = (): Record<string, unknown> => ({ ...syntheticChange(account).body });

  type Case = [
    route: string,
    path: string,
    build: () => Record<string, unknown>,
    mutate: (b: Record<string, unknown>) => void,
    field: string,
  ];

  const cases: Case[] = [
    // register
    ['/auth/register', 'preValidation (forbidden masterPassword)', registerBody, (b) => (b.masterPassword = 'synthetic leak phrase'), '/masterPassword'],
    ['/auth/register', 'schema (missing vaultKeyTag)', registerBody, (b) => delete b.vaultKeyTag, 'vaultKeyTag'],
    ['/auth/register', 'handler (31-byte vaultKeyEncrypted)', registerBody, (b) => (b.vaultKeyEncrypted = b64(31)), '/vaultKeyEncrypted'],
    // unlock
    ['/auth/unlock', 'preValidation (forbidden masterPassword)', unlockBody, (b) => (b.masterPassword = 'synthetic leak phrase'), '/masterPassword'],
    ['/auth/unlock', 'schema (missing identifier)', unlockBody, (b) => delete b.identifier, 'identifier'],
    ['/auth/unlock', 'handler (empty identifier)', unlockBody, (b) => (b.identifier = '   '), '/identifier'],
    // change-password
    ['/auth/change-password', 'preValidation (forbidden newPassword)', changeBody, (b) => (b.newPassword = 'synthetic leak phrase'), '/newPassword'],
    ['/auth/change-password', 'schema (missing newVaultKeyTag)', changeBody, (b) => delete b.newVaultKeyTag, 'newVaultKeyTag'],
    ['/auth/change-password', 'handler (31-byte newVaultKeyIv)', changeBody, (b) => (b.newVaultKeyIv = b64(31)), '/newVaultKeyIv'],
  ];

  it.each(cases)('%s — %s → 400, no proof left on request.body', async (route, _path, build, mutate, field) => {
    const body = build();
    const sentProofs = PROOF_KEYS.filter((k) => k in body);
    expect(sentProofs.length).toBeGreaterThan(0);
    mutate(body);

    const { res, keys, errorHandlerKeys } = await post(route, body);
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain(field);
    expect(keys).toBeDefined();
    // The 400 really went through the (wrapped) app error handler.
    expect(errorHandlerKeys).toBeDefined();

    const expectedRest = Object.keys(body)
      .filter((k) => !PROOF_KEYS.includes(k))
      .sort();
    // Error-handler stage: proofs already gone when the 400 is being built.
    for (const k of PROOF_KEYS) expect(errorHandlerKeys).not.toContain(k);
    expect(errorHandlerKeys).toEqual(expectedRest);
    // onResponse stage (last stage of the lifecycle).
    for (const k of PROOF_KEYS) expect(keys).not.toContain(k);
    // Probe control: every non-proof key of the sent body is still there, so
    // both probes really see request.body.
    expect(keys).toEqual(expectedRest);
    // No proof value in the 400 body either.
    for (const k of sentProofs) expect(res.body).not.toContain(String(body[k]));
  });

  it('a 2xx/401 request on the same routes also ends without proofs (handler path, unchanged)', async () => {
    const wrong = await post('/auth/unlock', { identifier: account.email, authProof: b64(32) });
    expect(wrong.res.statusCode).toBe(401);
    expect(wrong.keys).toEqual(['identifier']);
    const reg = registerBody();
    const created = await post('/auth/register', reg);
    expect(created.res.statusCode).toBe(201);
    expect(created.keys).not.toContain('authProof');
  });
});

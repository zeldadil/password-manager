/** QA probe (t_ee73a91a review, NOT part of the deliverable): username of
 * account B equals the email of account A. A §3.2 step 1 + prelogin must
 * resolve the identifier to A (email precedence). Results appended to
 * $QA_PROBE_OUT (vitest drops console output of passing tests). */
import { describe, it, beforeAll, afterAll } from 'vitest';
import './test-env';
import { appendFileSync } from 'node:fs';
import { createTestServer, type TestServer } from '../helpers/test-server';
import { registerAccount, syntheticAccount } from '../helpers/pm-v1-register';

const out = (s: string) => appendFileSync(process.env.QA_PROBE_OUT ?? '/dev/null', s + '\n');

describe('QA probe: email/username collision', () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await createTestServer('pm-qa-probe-');
  });
  afterAll(async () => {
    await t.close();
  });

  for (const order of ['victim-first', 'attacker-first'] as const) {
    it(order, async () => {
      const tag = order === 'victim-first' ? 'a' : 'b';
      const victimEmail = `v${tag}@example.test`;
      const victim = syntheticAccount({ email: victimEmail, username: `victim${tag}` });
      const attacker = syntheticAccount({ email: `att${tag}@example.test`, username: victimEmail });
      const regs = order === 'victim-first' ? [victim, attacker] : [attacker, victim];
      for (const a of regs) {
        const r = await registerAccount(t.server, a);
        out(`${order} register ${a === victim ? 'victim' : 'attacker'} -> ${r ? 'ok' : 'fail'}`);
      }
      const v = await t.server.inject({ method: 'POST', url: '/auth/unlock', payload: victim.unlockBody() });
      const a = await t.server.inject({
        method: 'POST',
        url: '/auth/unlock',
        payload: { identifier: victimEmail, authProof: attacker.authProof },
      });
      out(`${order} unlock(identifier=victim email, victim proof) -> ${v.statusCode}`);
      out(`${order} unlock(identifier=victim email, attacker proof) -> ${a.statusCode}`);
    });
  }
});

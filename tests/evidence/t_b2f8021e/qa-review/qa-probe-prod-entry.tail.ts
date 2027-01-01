
// ─── QA-PROBE (t_b2f8021e review, not committed to the PR) ───────────────────
import { appendFileSync } from 'node:fs';
import { hashRefreshToken } from '../src/auth/jwt';

describe('QA-PROBE t_b2f8021e: real entry point, NODE_ENV=production, refresh replay', () => {
  it('replay → 401 Invalid refresh token, one warn refresh_token_reuse line on stdout, no secret in capture', async () => {
    const out = process.env.QA_PROBE_OUT!;
    const app = await bootProduction();
    try {
      const acct = syntheticAccount({ email: 'qa-reuse-prod@example.test', username: 'qareuseprod' });
      const reg = await http(app.base, 'POST', '/auth/register', acct.registerBody);
      const unlock = await http(app.base, 'POST', '/auth/unlock', acct.unlockBody());
      const t1 = unlock.json as unknown as { accessToken: string; refreshToken: string };
      const rot = await http(app.base, 'POST', '/auth/refresh', { refreshToken: t1.refreshToken });
      const t2 = rot.json as unknown as { accessToken: string; refreshToken: string };
      const replay = await http(app.base, 'POST', '/auth/refresh', { refreshToken: t1.refreshToken });
      const unknown = await http(app.base, 'POST', '/auth/refresh', { refreshToken: `0.${randomBytes(32).toString('base64url')}` });
      const after = await http(app.base, 'POST', '/auth/refresh', { refreshToken: t2.refreshToken });
      const st = await fetch(`${app.base}/auth/status`, { headers: { authorization: `Bearer ${t2.accessToken}` } });
      const deadline = Date.now() + 5_000;
      while (!app.stdout().includes('refresh_token_reuse') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      await new Promise((r) => setTimeout(r, 300));
      const stdout = app.stdout();
      const lines = jsonLines(stdout);
      const ev = lines.filter((l) => l.securityEvent === 'refresh_token_reuse');
      const forb = forbiddenValues(acct, t1, []);
      forb.set('rotated access token', t2.accessToken);
      forb.set('rotated refresh token', t2.refreshToken);
      forb.set('hash(R1)', hashRefreshToken(t1.refreshToken));
      forb.set('hash(R2)', hashRefreshToken(t2.refreshToken));
      const rec = {
        register: reg.status, unlock: unlock.status, rotate: rot.status,
        replay: replay.status, replayBody: replay.json, unknown: unknown.status, unknownBody: unknown.json,
        bodiesEqual: JSON.stringify(replay.json) === JSON.stringify(unknown.json),
        currentAfterReplay: after.status, currentAfterReplayBody: after.json, statusWithRotatedAccess: st.status,
        reuseEvents: ev.map((e) => ({ level: e.level, sessionIdIsUuid: /^[0-9a-f-]{36}$/.test(String(e.sessionId)), ip: e.ip, msg: e.msg, keys: Object.keys(e).sort() })),
        stdoutJsonLines: lines.length, stderrBytes: app.stderr().length,
        leaks: leaks(stdout + app.stderr(), forb),
      };
      appendFileSync(out, JSON.stringify(rec) + '\n');
      expect(ev).toHaveLength(1);
    } finally {
      await app.stop();
    }
  }, 30_000);
});

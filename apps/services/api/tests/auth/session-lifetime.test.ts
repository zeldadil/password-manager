/** @fileoverview t_05d122b2 — ADR-008 C §14: the session lifetime follows
 * AUTO_LOCK_TIMEOUT_MS (D), bounded 1–60 min.
 *
 * Test type: API integration with a simulated clock (`vi.useFakeTimers({ toFake:
 * ['Date'] })`: every server clock read is `Date.now()` / `new Date()` at use
 * time, so `vi.setSystemTime` drives JWT iat/exp, last_used_at and the idle
 * checks).
 *
 *   AC1  unlock and refresh return `expiresIn` = D in seconds, and the access
 *        token's exp = iat + expiresIn (no 900 constant left on these paths).
 *   AC3  with D = 5 min and D = 30 min (one shorter, one longer than the 15-min
 *        default): the server accepts the session up to the deadline and
 *        refuses it just after (GET /api/v1/resources 401, refresh 401 "idle");
 *        the web banner, computed from `expiresIn` exactly like
 *        apps/web (SessionProvider.tsx: expiresAt = now + expiresIn * 1000;
 *        AutoLockBanner.tsx: visible while 0 < ceil((expiresAt - now) / 1000)
 *        <= 60), appears within the last 60 s before the refusal. Same after a
 *        refresh (Extend session), which moves the deadline.
 *   C4   invariant: the access token never expires while the server still
 *        accepts the session (exp >= lastUsedAt + D). Sweep of qa's spike
 *        (t_d4f78c48, attachment 613): for 8 sub-second unlock offsets, a
 *        request at lastUsedAt + D + dt (dt in ±1.5 s, 50 ms steps, plus the
 *        exact ±1 ms edges); a 401 on the request followed by a 200 refresh is
 *        a lock bypass (the web client refreshes automatically on a 401), and
 *        there must be none. The details the invariant rests on are pinned
 *        explicitly, so switching last_used_at to milliseconds or making the
 *        exp check strict turns this file red:
 *          - last_used_at is stored in whole seconds (floored), and iat equals it;
 *          - the exp second is inclusive (accepted at exp*1000 + 999 ms);
 *          - the server's last accepted instant is floor(unlock, s) + D.
 *
 * Synthetic data only (AR-4): random opaque authProofs (syntheticAccount).
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import './test-env';
import { eq } from 'drizzle-orm';
import { createTestServer, type TestServer } from '../helpers/test-server';
import { registerAccount, syntheticAccount, type PmV1TestAccount } from '../helpers/pm-v1-register';
import { config, AUTO_LOCK_TIMEOUT_ENV } from '../../src/config';
import { getJwtSecret, verifyAccessToken } from '../../src/auth/jwt';
import { sessions } from '../../src/schema';

const MIN = 60_000;
/** apps/web/src/components/AutoLockBanner.tsx WARN_SECONDS. */
const WARN_SECONDS = 60;

const savedEnv = process.env[AUTO_LOCK_TIMEOUT_ENV];
function setDelay(value: string | undefined): void {
  if (value === undefined) delete process.env[AUTO_LOCK_TIMEOUT_ENV];
  else process.env[AUTO_LOCK_TIMEOUT_ENV] = value;
}

interface TokenBody {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

function claims(token: string): { iat: number; exp: number; sessionId: string } {
  const payload = token.split('.')[1];
  return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8'));
}

/** Web client mirror: is the banner visible at `now` for a session whose
 * tokens were received at `receivedAt` with `expiresIn`? */
function bannerVisible(receivedAt: number, expiresIn: number, now: number): boolean {
  const expiresAt = receivedAt + expiresIn * 1000;
  const secondsLeft = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return secondsLeft > 0 && secondsLeft <= WARN_SECONDS;
}

/** First instant at which the web banner is visible (expiresAt - 60 s). */
function bannerStart(receivedAt: number, expiresIn: number): number {
  return receivedAt + expiresIn * 1000 - WARN_SECONDS * 1000;
}

/** One server per delay: D is read once, in createServer(). */
async function serverWithDelay(delayMs: string | undefined, prefix: string) {
  setDelay(delayMs);
  const t = await createTestServer(prefix);
  const account = syntheticAccount({ email: `${prefix}user@example.test`, username: `${prefix}user` });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2027, 0, 2, 9, 0, 0, 0));
  await registerAccount(t.server, account);
  return { t, account };
}

async function unlockAt(t: TestServer, account: PmV1TestAccount, at: number): Promise<TokenBody> {
  vi.setSystemTime(at);
  const res = await t.server.inject({ method: 'POST', url: '/auth/unlock', payload: account.unlockBody() });
  expect(res.statusCode).toBe(200);
  return res.json() as TokenBody;
}

async function getAt(t: TestServer, accessToken: string, at: number): Promise<number> {
  vi.setSystemTime(at);
  const res = await t.server.inject({
    method: 'GET',
    url: '/api/v1/resources',
    headers: { authorization: `Bearer ${accessToken}` },
  });
  return res.statusCode;
}

async function statusAt(t: TestServer, accessToken: string, at: number): Promise<number> {
  vi.setSystemTime(at);
  const res = await t.server.inject({
    method: 'GET',
    url: '/auth/status',
    headers: { authorization: `Bearer ${accessToken}` },
  });
  return res.statusCode;
}

async function refreshAt(t: TestServer, refreshToken: string, at: number) {
  vi.setSystemTime(at);
  return t.server.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken } });
}

afterEach(() => {
  vi.useRealTimers();
  setDelay(savedEnv);
});

// ─── AC1 + AC3: expiresIn = D, refusal just after D, banner in the last 60 s ──

describe.each([
  ['5 min', 5 * MIN],
  ['30 min', 30 * MIN],
])('t_05d122b2 AC1/AC3: AUTO_LOCK_TIMEOUT_MS = %s', (label, D) => {
  const prefix = `pm-t05d-${D / MIN}m-`;
  let t: TestServer;
  let account: PmV1TestAccount;

  beforeAll(async () => {
    ({ t, account } = await serverWithDelay(String(D), prefix));
    vi.useRealTimers();
  });
  afterAll(async () => {
    await t.close();
  });

  it(`config.autoLockTimeoutMs = ${label}`, () => {
    expect(config.autoLockTimeoutMs).toBe(D);
  });

  it.each([0, 750])(
    'unlock at a whole second + %i ms: expiresIn = D/1000 s, exp = iat + expiresIn, the server refuses just after D, the banner falls in the last 60 s',
    async (frac) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const T0 = Date.UTC(2027, 0, 2, 10 + frac / 250, 0, 0, frac);
      const body = await unlockAt(t, account, T0);

      // AC1: the delay, in seconds — not 900.
      expect(body.expiresIn).toBe(D / 1000);
      const c = claims(body.accessToken);
      expect(c.exp - c.iat).toBe(body.expiresIn);

      // Server deadline: last_used_at (whole seconds) + D; strict ">" check.
      const lastAccepted = Math.floor(T0 / 1000) * 1000 + D;
      const banner = bannerStart(T0, body.expiresIn);

      // The banner is not shown before bannerStart, is shown from it on.
      expect(bannerVisible(T0, body.expiresIn, banner - 1)).toBe(false);
      expect(bannerVisible(T0, body.expiresIn, banner)).toBe(true);
      // Still visible 1 ms before the last accepted instant (at a whole-second
      // unlock the client's countdown reaches 0 exactly at that instant).
      expect(bannerVisible(T0, body.expiresIn, lastAccepted - 1)).toBe(true);

      // It falls in the last 60 s before the refusal, and is not shorter than
      // 59 s (the server deadline is at most 999 ms ahead of the client's).
      expect(banner).toBeLessThanOrEqual(lastAccepted);
      expect(lastAccepted - banner).toBeLessThanOrEqual(WARN_SECONDS * 1000);
      expect(lastAccepted - banner).toBeGreaterThanOrEqual((WARN_SECONDS - 1) * 1000);

      // While the banner shows, the session still works.
      expect(await getAt(t, body.accessToken, banner)).toBe(200);
      expect(await getAt(t, body.accessToken, lastAccepted)).toBe(200);
      // GET /auth/status (auth/lock.ts, its own idle check) agrees at both edges.
      expect(await statusAt(t, body.accessToken, lastAccepted)).toBe(200);
      expect(await statusAt(t, body.accessToken, lastAccepted + 1)).toBe(401);
      // Just after the deadline the server refuses the session…
      expect(await getAt(t, body.accessToken, lastAccepted + 1)).toBe(401);
      // …and the client's automatic refresh cannot revive it.
      const r = await refreshAt(t, body.refreshToken, lastAccepted + 1);
      expect(r.statusCode).toBe(401);
      expect(r.json()).toMatchObject({ message: 'Session expired due to inactivity. Please re-unlock.' });
    },
  );

  it('refresh (Extend session): expiresIn = D/1000 again and the deadline moves to the refresh + D', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.UTC(2027, 0, 2, 14, 0, 0, 0);
    const first = await unlockAt(t, account, T0);

    // The user clicks "Extend session" while the banner shows.
    const T1 = bannerStart(T0, first.expiresIn) + 10_000 + 400;
    expect(bannerVisible(T0, first.expiresIn, T1)).toBe(true);
    const res = await refreshAt(t, first.refreshToken, T1);
    expect(res.statusCode).toBe(200);
    const second = res.json() as TokenBody;
    expect(second.expiresIn).toBe(D / 1000);
    const c = claims(second.accessToken);
    expect(c.exp - c.iat).toBe(second.expiresIn);

    const lastAccepted = Math.floor(T1 / 1000) * 1000 + D;
    const banner = bannerStart(T1, second.expiresIn);
    expect(lastAccepted - banner).toBeLessThanOrEqual(WARN_SECONDS * 1000);
    expect(lastAccepted - banner).toBeGreaterThanOrEqual((WARN_SECONDS - 1) * 1000);

    // Past the FIRST deadline the session lives on (the refresh moved it)…
    expect(await getAt(t, second.accessToken, T0 + D + 1000)).toBe(200);
    expect(bannerVisible(T1, second.expiresIn, T0 + D + 1000)).toBe(false);
    // …and ordinary requests do not reset it: it still ends at T1 + D.
    expect(await getAt(t, second.accessToken, banner)).toBe(200);
    expect(await getAt(t, second.accessToken, lastAccepted)).toBe(200);
    expect(await getAt(t, second.accessToken, lastAccepted + 1)).toBe(401);
    expect((await refreshAt(t, second.refreshToken, lastAccepted + 1)).statusCode).toBe(401);
  });
});

// ─── AC1 / criterion 5: unset → the 15-min default ────────────────────────────

describe('t_05d122b2: AUTO_LOCK_TIMEOUT_MS unset → 15 min, expiresIn 900', () => {
  it('expiresIn = 900 and the session ends 15 min after the unlock', async () => {
    const { t, account } = await serverWithDelay(undefined, 'pm-t05d-default-');
    try {
      expect(config.autoLockTimeoutMs).toBe(15 * MIN);
      const T0 = Date.UTC(2027, 0, 2, 16, 0, 0, 0);
      const body = await unlockAt(t, account, T0);
      expect(body.expiresIn).toBe(900);
      expect(await getAt(t, body.accessToken, T0 + 15 * MIN)).toBe(200);
      expect(await getAt(t, body.accessToken, T0 + 15 * MIN + 1)).toBe(401);
    } finally {
      await t.close();
    }
  });
});

// ─── Criterion 4: exp >= lastUsedAt + D, boundary sweep (qa spike) ────────────

// The third column is the expected TTL in seconds, written out (not computed
// with the implementation's formula). 90.4 s pins ceil against its nearest
// alternative: round(90.4) = 90 would give exp = lastUsedAt + 90 s < lastUsedAt
// + D (qa mutant Q1, review round 1); 90.5 s alone cannot tell ceil from round.
describe.each([
  ['30 min', 30 * MIN, 1800],
  ['5 min', 5 * MIN, 300],
  ['90.5 s (not a whole second: expiresIn is rounded up)', 90_500, 91],
  ['90.4 s (fraction < .5: rounded up, not to nearest)', 90_400, 91],
])('t_05d122b2 criterion 4: the access token never expires before the idle deadline — D = %s', (_label, D, ttlSec) => {
  const prefix = `pm-t05d-inv-${D}-`;
  let t: TestServer;
  let account: PmV1TestAccount;

  beforeAll(async () => {
    ({ t, account } = await serverWithDelay(String(D), prefix));
    vi.useRealTimers();
  });
  afterAll(async () => {
    await t.close();
  });

  it('pins: last_used_at is whole seconds (floored) and iat equals it; exp = iat + ceil(D/1000); the exp second is inclusive', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.UTC(2027, 0, 2, 17, 0, 0, 999);
    const body = await unlockAt(t, account, T0);
    const c = claims(body.accessToken);

    const row = t.db.$client
      .prepare('SELECT last_used_at AS lastUsedAt FROM sessions WHERE id = ?')
      .get(c.sessionId) as { lastUsedAt: number };
    // Raw column value: seconds, floored (a switch to milliseconds breaks this).
    expect(row.lastUsedAt).toBe(Math.floor(T0 / 1000));
    expect(c.iat).toBe(row.lastUsedAt);
    const viaOrm = await t.db.query.sessions.findFirst({ where: eq(sessions.id, c.sessionId) });
    expect(viaOrm?.lastUsedAt?.getTime()).toBe(Math.floor(T0 / 1000) * 1000);

    expect(body.expiresIn).toBe(ttlSec);
    expect(c.exp).toBe(c.iat + ttlSec);
    // Hence exp (s) >= lastUsedAt + D (ms → s), the invariant itself.
    expect(c.exp * 1000).toBeGreaterThanOrEqual(row.lastUsedAt * 1000 + D);

    // Inclusive exp second (a strict `exp <= now` check breaks this).
    vi.setSystemTime(c.exp * 1000 + 999);
    expect(verifyAccessToken(body.accessToken, getJwtSecret()).exp).toBe(c.exp);
    vi.setSystemTime((c.exp + 1) * 1000);
    expect(() => verifyAccessToken(body.accessToken, getJwtSecret())).toThrow('AUTH_INVALID_TOKEN');
  });

  it('sweep ±1.5 s around lastUsedAt + D for 8 sub-second unlock offsets: 0 lock bypass (401 then refresh 200), and the server refuses exactly after floor(unlock, s) + D', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const offsets: number[] = [];
    for (let dt = -1500; dt <= 1500; dt += 50) offsets.push(dt);
    offsets.push(-1, 1); // the exact edges around the deadline (dt = 0 is in the grid)

    const bypasses: string[] = [];
    const wrongVerdicts: string[] = [];
    let probes = 0;
    for (const frac of [0, 1, 250, 499, 500, 501, 750, 999]) {
      for (const dt of offsets) {
        const T0 = Date.UTC(2027, 0, 3, 0, 0, 0, 0) + probes * 10_000_000 + frac;
        const body = await unlockAt(t, account, T0);
        const lastAccepted = Math.floor(T0 / 1000) * 1000 + D;
        const at = lastAccepted + dt;
        probes += 1;

        const status = await getAt(t, body.accessToken, at);
        if (status === 401) {
          const r = await refreshAt(t, body.refreshToken, at);
          if (r.statusCode === 200) bypasses.push(`frac=${frac}ms dt=${dt}ms`);
        }
        const expected = dt <= 0 ? 200 : 401;
        if (status !== expected) wrongVerdicts.push(`frac=${frac}ms dt=${dt}ms got ${status}, expected ${expected}`);
      }
    }
    expect(probes).toBe(8 * offsets.length);
    expect(bypasses).toEqual([]);
    expect(wrongVerdicts).toEqual([]);
  }, 60_000);
});

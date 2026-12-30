/**
 * Server-clock control for the E2E API process (QA-002a, t_6adb0178).
 *
 * TEST HARNESS ONLY. Loaded with `--import` by `start-api.mjs`, never by the
 * application itself, and inert unless `E2E_CLOCK_CONTROL_PORT` is set.
 *
 * Why: two critical paths depend on server-side wall-clock windows that are
 * fixed in code and far too long for a test run —
 *   - the account lockout after 5 wrong unlocks lasts 15 min (ADR-008 A §6.1,
 *     `LOCKOUT_DURATION_MS` in apps/services/api/src/auth/verify-proof.ts);
 *   - the access token lives 15 min and the refresh is refused after
 *     `AUTO_LOCK_TIMEOUT_MS` of inactivity (apps/services/api/src/auth/refresh.ts).
 * Instead of sleeping, the test moves the API's clock FORWARD. The browser's
 * clock is moved with Playwright's `page.clock` in the same step.
 *
 * Mechanics: `Date.now()` and an argument-less `new Date()` return the real
 * time plus a monotonic offset. The offset only ever grows (`POST /advance`),
 * so a timestamp the server issued earlier is never in its own future.
 * `instanceof Date` keeps working for dates created before the patch.
 *
 * Control endpoint (bound to 127.0.0.1 only):
 *   GET  /offset             -> {"offsetMs": n}
 *   POST /advance?ms=<n>     -> {"offsetMs": n}   (0 < n <= 1 day)
 * Nothing secret ever passes through it.
 */

import { createServer } from 'node:http';

const port = Number(process.env.E2E_CLOCK_CONTROL_PORT ?? '');

if (Number.isInteger(port) && port > 0) {
  const RealDate = globalThis.Date;
  let offsetMs = 0;

  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offsetMs);
      else super(...args);
    }

    static now() {
      return RealDate.now() + offsetMs;
    }

    static [Symbol.hasInstance](value) {
      return value instanceof RealDate;
    }
  }

  globalThis.Date = ShiftedDate;

  const MAX_STEP_MS = 24 * 60 * 60 * 1000;

  const control = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname === '/offset') return reply(200, { offsetMs });
    if (req.method === 'POST' && url.pathname === '/advance') {
      const step = Number(url.searchParams.get('ms'));
      if (!Number.isInteger(step) || step <= 0 || step > MAX_STEP_MS) {
        return reply(400, { error: 'ms must be an integer in (0, 86400000]' });
      }
      offsetMs += step;
      return reply(200, { offsetMs });
    }
    return reply(404, { error: 'not found' });
  });

  control.listen(port, '127.0.0.1');
  // Do not keep the API process alive on account of the control socket.
  control.unref();
}

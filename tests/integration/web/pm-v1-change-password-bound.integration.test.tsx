/**
 * @license
 * t_5ab15091 (decision t_09a57d85, ADR-008 C §10): the change-password page
 * bounds local wrong-current-password guesses and treats a lost / non-definitive
 * reply as an unknown outcome. Full stack.
 *
 * Test type: integration — real Fastify server (createServer) + real SQLite +
 * the real web app (buildRoutes: A11yLayout → SessionProvider → pages) in
 * jsdom, with the REAL client crypto (Argon2id → HKDF, AES-GCM rewrap through
 * WebCrypto), so a wrong current password fails exactly as in production: on
 * the AES-GCM tag, before anything is sent. global.fetch is routed to
 * server.inject(); every request is recorded.
 *
 * Covers:
 *  - AC1: 3 local failures → the session is locked through useLock (POST
 *    /auth/lock, which the server honours: the refresh token is refused
 *    afterwards); no /auth/change-password request ever reached the server;
 *    the user has to unlock again (POST /auth/unlock, server-counted), and the
 *    new unlock resets the count.
 *  - AC2: the server COMMITS the change, then the reply is lost (network) or
 *    replaced by a proxy 504 → the unknown-outcome guidance on the unlock
 *    screen and a locked session, never "could not be changed"; unlocking with
 *    the new password settles it.
 *
 * AR-4: synthetic data only (example.test identities, generated passwords).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { configure, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';

import { createServer } from '../../../apps/services/api/src/server';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../../../apps/services/api/src/schema';
import { setTestDbOverride } from '../../../apps/services/api/src/db';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildRoutes } from '../../../apps/web/src/routes';
import { useSession, type SessionContextValue } from '../../../apps/web/src/auth/SessionProvider';
import { AUTH_MESSAGES } from '../../../apps/web/src/auth/MasterPasswordForm';
import { CHANGE_PASSWORD_MESSAGES } from '../../../apps/web/src/pages/ChangePasswordPage';
import { createQueryClient } from '../../../apps/web/src/queryClient';
import {
  clientUnlock,
  derivedAccount,
  registerAccount,
} from '../../../apps/services/api/tests/helpers/pm-v1-register';

configure({ asyncUtilTimeout: 30_000 });
const SLOW = 180_000;

const tmpDir = mkdtempSync(join(tmpdir(), 'pm-t5ab15091-'));
const dbPath = join(tmpDir, 'test.db');

// ── Fixtures (synthetic) ────────────────────────────────────────────────────────
const BOUND_EMAIL = 'bound-user@example.test';
const LOST_EMAIL = 'bound-lost@example.test';
const PROXY_EMAIL = 'bound-proxy@example.test';
const OLD_PW = 'bound-Synthetic-Old-Pässword-2026';
const NEW_PW = 'bound-Synthetic-New-Pässword-2026';
const WRONG_PW = 'bound-wrong-password-0000';

let serverInstance: ReturnType<typeof createServer>;

beforeAll(async () => {
  const setupDb = new Database(dbPath);
  setupDb.exec('PRAGMA foreign_keys = ON;');
  migrate(drizzle(setupDb, { schema }), {
    migrationsFolder: `${import.meta.dirname}/../../../apps/services/api/migrations`,
  });
  setupDb.close();

  const sql = new Database(dbPath);
  sql.exec('PRAGMA foreign_keys = ON;');
  setTestDbOverride(drizzle(sql, { schema }));

  serverInstance = createServer({ logger: false });
  await serverInstance.ready();

  for (const [email, username] of [
    [BOUND_EMAIL, 'bounduser'],
    [LOST_EMAIL, 'boundlost'],
    [PROXY_EMAIL, 'boundproxy'],
  ]) {
    await registerAccount(serverInstance, await derivedAccount({ email, username, masterPassword: OLD_PW }));
  }
}, SLOW);

afterAll(async () => {
  await serverInstance.close();
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
});

// ── Network capture: global.fetch → server.inject() ─────────────────────────────
interface WireRecord {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  status: number;
}

let wire: WireRecord[] = [];

/**
 * After the server has handled POST /auth/change-password, what the client
 * gets back: the real reply, a lost reply (fetch rejects), or a proxy 504.
 */
let changeReply: 'real' | 'lost' | 'proxy-504' = 'real';

function stubFetchForServer() {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof url === 'string' ? url : url.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : '';
    const headers = init?.headers ? Object.fromEntries(new Headers(init.headers)) : {};
    const res = await serverInstance.inject({
      method: method as 'GET' | 'POST',
      url: urlStr,
      payload: body ? JSON.parse(body) : undefined,
      headers,
    });
    wire.push({ method, url: urlStr, headers, body, status: res.statusCode });
    if (urlStr === '/auth/change-password' && changeReply === 'lost') {
      throw new TypeError('Failed to fetch');
    }
    if (urlStr === '/auth/change-password' && changeReply === 'proxy-504') {
      return new Response('<html>504 Gateway Timeout</html>', { status: 504 });
    }
    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

function expectWireFreeOf(...passwords: string[]) {
  for (const rec of wire) {
    const haystack = `${rec.url}\n${JSON.stringify(rec.headers)}\n${rec.body}`;
    for (const password of passwords) {
      expect(haystack, `${rec.method} ${rec.url} leaks a master password`).not.toContain(password);
    }
  }
}

// ── App rendering with a session probe ──────────────────────────────────────────
const probe: { session: SessionContextValue | null } = { session: null };

function Probe() {
  probe.session = useSession();
  return null;
}

function withProbe(routeList: RouteObject[]): RouteObject[] {
  const root = routeList[0];
  return [
    {
      ...root,
      children: root.children?.map((child) => ({
        ...child,
        element: (
          <>
            <Probe />
            {child.element}
          </>
        ),
      })),
    },
  ] as RouteObject[];
}

function renderApp(initialPath: string) {
  const router = createMemoryRouter(withProbe(buildRoutes()), { initialEntries: [initialPath] });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

let setItem: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  wire = [];
  changeReply = 'real';
  probe.session = null;
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', stubFetchForServer());
  setItem = vi.spyOn(Storage.prototype, 'setItem');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type User = ReturnType<typeof userEvent.setup>;
type Router = ReturnType<typeof renderApp>;

async function signIn(user: User, email: string, password: string, button = 'Sign in') {
  await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Master password'), password);
  await user.click(screen.getByRole('button', { name: button }));
  await screen.findByRole('heading', { name: 'Vault', level: 1 });
}

async function openChangePassword(user: User, router: Router) {
  await router.navigate('/settings');
  await user.click(await screen.findByRole('link', { name: 'Change master password' }));
  await screen.findByRole('heading', { name: 'Change master password', level: 1 });
}

async function submitChange(user: User, current: string, next: string) {
  await user.type(screen.getByLabelText('Current master password'), current);
  await user.type(screen.getByLabelText('New master password'), next);
  await user.type(screen.getByLabelText('Confirm new master password'), next);
  await user.click(screen.getByRole('button', { name: 'Change master password' }));
}

const trace = () => wire.map((r) => `${r.method} ${r.url} ${r.status}`);

async function expectLocked(router: Router, notice: string) {
  expect(await screen.findByRole('heading', { name: 'Unlock', level: 1 })).toBeTruthy();
  expect(router.state.location.pathname).toBe('/unlock');
  expect(screen.getByText(notice)).toHaveAttribute('role', 'status');
  await waitFor(() => expect(probe.session?.active).toBe(false));
  expect(probe.session?.accessToken).toBeNull();
  expect(probe.session?.vaultKey).toBeNull();
  expect(probe.session?.account).toBeNull();
}

describe('t_5ab15091: change-password bound + unknown outcome (ADR-008 C §10), full stack', () => {
  it(
    'AC1: 3 wrong current passwords (real AES-GCM tag failures) lock the session; nothing reached /auth/change-password; a new unlock is required and resets the count',
    async () => {
      const user = userEvent.setup();
      const router = renderApp('/login');
      await signIn(user, BOUND_EMAIL, OLD_PW);
      const { refreshToken } = probe.session!;
      await openChangePassword(user, router);
      wire = [];

      for (let i = 0; i < 2; i++) {
        await submitChange(user, WRONG_PW, NEW_PW);
        expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.invalid);
        expect(router.state.location.pathname).toBe('/settings/change-password');
      }
      await submitChange(user, WRONG_PW, NEW_PW);
      await expectLocked(router, AUTH_MESSAGES.changePasswordAttempts);

      // Three prelogins (local failures send nothing else), then the lock.
      expect(trace()).toEqual([
        'POST /auth/prelogin 200',
        'POST /auth/prelogin 200',
        'POST /auth/prelogin 200',
        'POST /auth/lock 200',
      ]);
      expect(wire.some((r) => r.url === '/auth/change-password')).toBe(false);
      expectWireFreeOf(WRONG_PW, NEW_PW, OLD_PW);

      // The lock really ended the session server-side.
      const refresh = await serverInstance.inject({
        method: 'POST',
        url: '/auth/refresh',
        payload: { refreshToken },
      });
      expect(refresh.statusCode).toBe(401);

      // The user unlocks again: the server-counted step.
      wire = [];
      await signIn(user, BOUND_EMAIL, OLD_PW, 'Unlock');
      expect(trace()).toEqual(['POST /auth/prelogin 200', 'POST /auth/unlock 200']);

      // Fresh count: one more wrong guess does not lock.
      await openChangePassword(user, router);
      wire = [];
      await submitChange(user, WRONG_PW, NEW_PW);
      expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.invalid);
      expect(probe.session?.active).toBe(true);
      expect(trace()).toEqual(['POST /auth/prelogin 200']);

      // The password did not change: the old one still unlocks.
      const old = await clientUnlock(serverInstance, BOUND_EMAIL, OLD_PW, { remoteAddress: '198.51.100.61' });
      expect(old.unlock.statusCode).toBe(200);
      expect(setItem).not.toHaveBeenCalled();
    },
    SLOW,
  );

  for (const [label, email, mode] of [
    ['reply lost after the server committed', LOST_EMAIL, 'lost'],
    ['proxy 504 after the server committed', PROXY_EMAIL, 'proxy-504'],
  ] as const) {
    it(
      `AC2: ${label} → unknown-outcome guidance + locked session; the new password then unlocks`,
      async () => {
        const user = userEvent.setup();
        const router = renderApp('/login');
        await signIn(user, email, OLD_PW);
        await openChangePassword(user, router);
        wire = [];
        changeReply = mode;

        await submitChange(user, OLD_PW, NEW_PW);
        await expectLocked(router, AUTH_MESSAGES.changePasswordUnknown);
        expect(document.body.textContent).not.toContain(CHANGE_PASSWORD_MESSAGES.failed);
        expect(document.body.textContent).not.toContain(CHANGE_PASSWORD_MESSAGES.network);

        // The server did commit (200), then useLock's /auth/lock got a 401
        // because the change had already revoked every token (B §5).
        expect(trace()).toEqual([
          'POST /auth/prelogin 200',
          'POST /auth/change-password 200',
          'POST /auth/lock 401',
        ]);
        expectWireFreeOf(OLD_PW, NEW_PW);

        // As the guidance says: the new password settles it.
        changeReply = 'real';
        wire = [];
        await signIn(user, email, NEW_PW, 'Unlock');
        expect(trace()).toEqual(['POST /auth/prelogin 200', 'POST /auth/unlock 200']);
        expect(probe.session?.vaultKey).toBeInstanceOf(CryptoKey);
      },
      SLOW,
    );
  }
});

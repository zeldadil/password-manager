/**
 * @license
 * FE-OPB-2 (t_a2cc6e9c): pm-v1 master-password change through the web UI, full stack.
 *
 * Test type: integration — real Fastify server (createServer) + real SQLite +
 * the real web app (buildRoutes: A11yLayout → SessionProvider → pages) in
 * jsdom, with the REAL client crypto: Argon2id (argon2-browser WASM) → HKDF →
 * authProof, and AES-GCM wrap / rewrapVaultKey / unwrap through WebCrypto.
 * global.fetch is routed to server.inject(); every request is recorded.
 *
 * Acceptance criteria (card t_a2cc6e9c):
 *   AC1 — the page derives the old and new material client-side, re-wraps the
 *         vault key and sends the single ADR-008 C §6 request; no password and
 *         no key is transmitted (network assertions on every request).
 *   AC2 — on success the session is closed (tokens revoked server-side: the
 *         old access and refresh tokens are refused) and the user is sent to
 *         unlock, which works with the new password and yields the same vault
 *         key.
 *   AC3 — happy path; wrong old password (generic message; a real server 401
 *         is also driven, through the shared lockout); basic form a11y is in
 *         src/pages/ChangePasswordPage.test.tsx and the route axe sweep.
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

// Every unlock / change runs real Argon2id derivations (~1 s each here).
configure({ asyncUtilTimeout: 30_000 });
const SLOW = 120_000;

const tmpDir = mkdtempSync(join(tmpdir(), 'pm-feopb2-'));
const dbPath = join(tmpDir, 'test.db');

// ── Fixtures (synthetic) ────────────────────────────────────────────────────────
const EMAIL = 'feopb2-user@example.test';
const OLD_PW = 'feopb2-Synthetic-Old-Pässword-2026';
const NEW_PW = 'feopb2-Synthetic-New-Pässword-2026';
const WRONG_PW = 'feopb2-wrong-password-0000';
const LOCKED_EMAIL = 'feopb2-locked@example.test';
const LOCKED_PW = 'feopb2-Synthetic-Locked-Pässword';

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

  // Registration through the real client derivation (API test helper).
  for (const [email, username, masterPassword] of [
    [EMAIL, 'feopb2user', OLD_PW],
    [LOCKED_EMAIL, 'feopb2locked', LOCKED_PW],
  ]) {
    await registerAccount(serverInstance, await derivedAccount({ email, username, masterPassword }));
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
  response: string;
}

let wire: WireRecord[] = [];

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
    wire.push({ method, url: urlStr, headers, body, status: res.statusCode, response: res.body });
    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

function passwordForms(password: string): string[] {
  const utf8 = Buffer.from(password.normalize('NFC'), 'utf8');
  return [
    password,
    password.normalize('NFC'),
    password.normalize('NFD'),
    JSON.stringify(password).slice(1, -1),
    utf8.toString('base64'),
    utf8.toString('base64url'),
    utf8.toString('hex'),
    encodeURIComponent(password),
  ];
}

function expectWireFreeOf(...passwords: string[]) {
  expect(wire.length).toBeGreaterThan(0);
  for (const rec of wire) {
    const haystack = `${rec.url}\n${JSON.stringify(rec.headers)}\n${rec.body}`;
    for (const password of passwords) {
      for (const form of passwordForms(password)) {
        expect(haystack, `${rec.method} ${rec.url} leaks a master password`).not.toContain(form);
      }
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
const indexedDbOpen = vi.fn();

beforeEach(() => {
  wire = [];
  probe.session = null;
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', stubFetchForServer());
  vi.stubGlobal('indexedDB', { open: indexedDbOpen, deleteDatabase: vi.fn() });
  indexedDbOpen.mockClear();
  setItem = vi.spyOn(Storage.prototype, 'setItem');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type User = ReturnType<typeof userEvent.setup>;

async function signIn(user: User, email: string, password: string, button = 'Sign in') {
  await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Master password'), password);
  await user.click(screen.getByRole('button', { name: button }));
  await screen.findByRole('heading', { name: 'Vault', level: 1 });
}

/** Settings → "Change master password" link (real navigation, not a URL jump). */
async function openChangePassword(user: User, router: ReturnType<typeof renderApp>) {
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

async function aesProbe(encryptKey: CryptoKey, decryptKey: CryptoKey): Promise<boolean> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const text = new TextEncoder().encode('feopb2 vault key probe');
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encryptKey, text);
  try {
    const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, decryptKey, sealed);
    return new TextDecoder().decode(opened) === 'feopb2 vault key probe';
  } catch {
    return false;
  }
}

// Tests run in order: the wrong-password case runs before the change.
describe('FE-OPB-2: master-password change through the web UI (pm-v1)', () => {
  it(
    'AC3: a wrong current password shows the generic message, sends no change request and keeps the session',
    async () => {
      const user = userEvent.setup();
      const router = renderApp('/login');
      await signIn(user, EMAIL, OLD_PW);
      await openChangePassword(user, router);
      wire = [];

      await submitChange(user, WRONG_PW, NEW_PW);

      expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.invalid);
      expect(document.body.textContent).not.toContain('Invalid credentials');
      // The old password fails the AES-GCM tag of the wrapped vault key before
      // anything is sent: only the prelogin went out.
      expect(wire.map((r) => `${r.method} ${r.url} ${r.status}`)).toEqual(['POST /auth/prelogin 200']);
      expect(screen.getByLabelText('Current master password')).toHaveValue('');
      expect(probe.session?.active).toBe(true);
      expect(probe.session?.vaultKey).toBeInstanceOf(CryptoKey);
      expectWireFreeOf(WRONG_PW, NEW_PW, OLD_PW);
    },
    SLOW,
  );

  it(
    'AC1 + AC2: one C §6 request without password or key; session ended, tokens revoked; unlock with the new password gives the same vault key',
    async () => {
      const user = userEvent.setup();
      const router = renderApp('/login');
      await signIn(user, EMAIL, OLD_PW);

      const before = probe.session!;
      const keyBefore = before.vaultKey!;
      const { accessToken, refreshToken } = before;
      expect(keyBefore).toBeInstanceOf(CryptoKey);
      expect(before.account?.identifier).toBe(EMAIL);

      await openChangePassword(user, router);
      wire = [];
      await submitChange(user, OLD_PW, NEW_PW);

      // AC2: back on the unlock screen with the confirmation, session gone.
      expect(await screen.findByRole('heading', { name: 'Unlock', level: 1 })).toBeTruthy();
      expect(router.state.location.pathname).toBe('/unlock');
      expect(screen.getByText(AUTH_MESSAGES.passwordChanged)).toHaveAttribute('role', 'status');
      await waitFor(() => expect(probe.session?.active).toBe(false));
      expect(probe.session?.accessToken).toBeNull();
      expect(probe.session?.refreshToken).toBeNull();
      expect(probe.session?.vaultKey).toBeNull();
      expect(probe.session?.account).toBeNull();

      // AC1: prelogin then the single change request; nothing else (no
      // /auth/lock — the tokens are already revoked).
      expect(wire.map((r) => `${r.method} ${r.url} ${r.status}`)).toEqual([
        'POST /auth/prelogin 200',
        'POST /auth/change-password 200',
      ]);
      const body = JSON.parse(wire[1].body) as Record<string, string>;
      expect(Object.keys(body).sort()).toEqual(
        [
          'identifier',
          'newAuthProof',
          'newVaultKeyEncrypted',
          'newVaultKeyIv',
          'newVaultKeyTag',
          'newVerifierSecret',
          'oldAuthProof',
        ].sort(),
      );
      const size = (b64: string) => Buffer.from(b64, 'base64').length;
      expect(
        ['oldAuthProof', 'newVerifierSecret', 'newAuthProof', 'newVaultKeyEncrypted', 'newVaultKeyIv', 'newVaultKeyTag'].map(
          (k) => size(body[k]),
        ),
      ).toEqual([32, 32, 32, 32, 12, 16]);
      // No password (any encoding) in any request; the 200 reply is B §6's
      // { id, email, username, kdfParams } — no token.
      expectWireFreeOf(OLD_PW, NEW_PW);
      expect(Object.keys(JSON.parse(wire[1].response)).sort()).toEqual([
        'email',
        'id',
        'kdfParams',
        'username',
      ]);

      // AC2: the server revoked the old tokens (token_gen, B §5).
      const refresh = await serverInstance.inject({
        method: 'POST',
        url: '/auth/refresh',
        payload: { refreshToken },
      });
      expect(refresh.statusCode).toBe(401);
      const data = await serverInstance.inject({
        method: 'GET',
        url: '/api/v1/resources',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(data.statusCode).toBe(401);

      // Unlock with the NEW password through the UI → same vault key.
      wire = [];
      await signIn(user, EMAIL, NEW_PW, 'Unlock');
      const keyAfter = probe.session!.vaultKey!;
      expect(keyAfter).toBeInstanceOf(CryptoKey);
      expect(keyAfter.extractable).toBe(false);
      expect(await aesProbe(keyBefore, keyAfter)).toBe(true);
      expect(await aesProbe(keyAfter, keyBefore)).toBe(true);
      expectWireFreeOf(NEW_PW);

      // The old password no longer unlocks.
      const old = await clientUnlock(serverInstance, EMAIL, OLD_PW, { remoteAddress: '198.51.100.21' });
      expect(old.unlock.statusCode).toBe(401);

      expect(setItem).not.toHaveBeenCalled();
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
      expect(indexedDbOpen).not.toHaveBeenCalled();
    },
    SLOW,
  );

  it(
    'AC3: a real server 401 (account locked by failed unlocks) shows the same generic message without server text',
    async () => {
      const user = userEvent.setup();
      const router = renderApp('/login');
      await signIn(user, LOCKED_EMAIL, LOCKED_PW);
      await openChangePassword(user, router);

      // Five failed unlocks elsewhere lock the account (A §6.1); the lockout
      // counter is shared with change-password (B §1).
      for (let i = 0; i < 5; i++) {
        const r = await clientUnlock(serverInstance, LOCKED_EMAIL, WRONG_PW, {
          remoteAddress: `198.51.100.${40 + i}`,
        });
        expect(r.unlock.statusCode).toBe(401);
      }

      wire = [];
      await submitChange(user, LOCKED_PW, NEW_PW);

      expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.invalid);
      expect(document.body.textContent).not.toContain('Invalid credentials');
      expect(wire.map((r) => `${r.url} ${r.status}`)).toEqual([
        '/auth/prelogin 200',
        '/auth/change-password 401',
      ]);
      expect(probe.session?.active).toBe(true);
      expect(router.state.location.pathname).toBe('/settings/change-password');
      expectWireFreeOf(LOCKED_PW, NEW_PW);
    },
    SLOW,
  );
});

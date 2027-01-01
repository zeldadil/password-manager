/**
 * @license
 * FE-OPB-1 (t_2d3834a5): pm-v1 web registration + two-step unlock, full stack.
 *
 * Test type: integration — real Fastify server (createServer) + real SQLite +
 * the real web app (buildRoutes: A11yLayout → SessionProvider → pages) rendered
 * in jsdom, with the REAL client derivation: NFC → Argon2id (argon2-browser
 * WASM, loaded by packages/crypto/tests/setup/argon2-browser-node.ts) → HKDF →
 * authProof, and AES-GCM wrap/unwrap through WebCrypto. global.fetch is routed
 * to server.inject(); every request is recorded for the network assertions.
 *
 * Acceptance criteria (card t_2d3834a5):
 *   AC1 — registration generates salt + verifierSecret (CSPRNG), derives through
 *         packages/crypto and sends the ADR-008 A §2.1 body; a network test
 *         proves no request contains the master password.
 *   AC2 — unlock is prelogin then unlock; the vault key is unwrapped client-side
 *         and held only in memory (SessionProvider); never in localStorage,
 *         sessionStorage or IndexedDB; cleared on lock and on sign-out.
 *   AC3 — full flow against the API; generic 401 message with no detail;
 *         "deriving" state visible while Argon2id runs.
 *
 * AR-4: synthetic data only (example.test identities, generated passwords).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { configure, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';

import { createServer } from '../../../apps/services/api/src/server';
import { openTestSqlite } from '../../../apps/services/api/tests/helpers/test-sqlite';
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
import { REGISTER_MESSAGES } from '../../../apps/web/src/pages/RegisterPage';
import { createQueryClient } from '../../../apps/web/src/queryClient';
import { clientUnlock } from '../../../apps/services/api/tests/helpers/pm-v1-register';

// Every login/registration runs a real Argon2id derivation (~1 s here).
configure({ asyncUtilTimeout: 20_000 });
const SLOW = 60_000;

const tmpDir = mkdtempSync(join(tmpdir(), 'pm-feopb1-'));
const dbPath = join(tmpDir, 'test.db');

// ── Fixtures (synthetic) ────────────────────────────────────────────────────────
const EMAIL = 'feopb1-user@example.test';
const USERNAME = 'feopb1user';
const MASTER_PW = 'feopb1-Synthetic-Master-Pässword-2026';
const WRONG_PW = 'feopb1-wrong-password-0000';

let serverInstance: ReturnType<typeof createServer>;

beforeAll(async () => {
  const setupDb = openTestSqlite(dbPath);
  migrate(drizzle(setupDb, { schema }), {
    migrationsFolder: `${import.meta.dirname}/../../../apps/services/api/migrations`,
  });
  setupDb.close();

  const sql = openTestSqlite(dbPath);
  setTestDbOverride(drizzle(sql, { schema }));

  serverInstance = createServer({ logger: false });
  await serverInstance.ready();
});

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
    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

/** Every encoding of the master password a careless client could put on the wire. */
function passwordForms(password: string): string[] {
  const utf8 = Buffer.from(password.normalize('NFC'), 'utf8');
  return [
    password,
    password.normalize('NFC'),
    password.normalize('NFD'),
    JSON.stringify(password).slice(1, -1), // JSON-escaped
    utf8.toString('base64'),
    utf8.toString('base64url'),
    utf8.toString('hex'),
    encodeURIComponent(password),
  ];
}

function expectWireFreeOf(password: string) {
  expect(wire.length).toBeGreaterThan(0);
  for (const rec of wire) {
    const haystack = `${rec.url}\n${JSON.stringify(rec.headers)}\n${rec.body}`;
    for (const form of passwordForms(password)) {
      expect(haystack, `${rec.method} ${rec.url} leaks the master password`).not.toContain(form);
    }
  }
}

// ── App rendering with a session probe (same provider the pages use) ───────────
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

// ── Storage guards (AC2) ────────────────────────────────────────────────────────
const indexedDbOpen = vi.fn();
let setItem: ReturnType<typeof vi.spyOn>;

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

function expectNothingPersisted() {
  expect(setItem).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  expect(indexedDbOpen).not.toHaveBeenCalled();
}

async function signIn(user: ReturnType<typeof userEvent.setup>, password: string, button = 'Sign in') {
  await user.type(screen.getByLabelText('Email'), EMAIL);
  await user.type(screen.getByLabelText('Master password'), password);
  await user.click(screen.getByRole('button', { name: button }));
}

// Tests run in order: the first one creates the account the others use.
describe('FE-OPB-1: pm-v1 registration through the web UI (AC1)', () => {
  it(
    'registers with a client-derived A §2.1 body, shows "deriving", and no request carries the master password',
    async () => {
      const user = userEvent.setup();
      renderApp('/register');

      await user.type(screen.getByLabelText('Email'), EMAIL);
      await user.type(screen.getByLabelText('Username'), USERNAME);
      await user.type(screen.getByLabelText('Master password'), MASTER_PW);
      await user.type(screen.getByLabelText('Confirm master password'), MASTER_PW);
      await user.click(screen.getByRole('checkbox', { name: REGISTER_MESSAGES.acknowledge }));
      await user.click(screen.getByRole('button', { name: 'Create account' }));

      // AC3: the derivation state is visible while Argon2id runs.
      expect(await screen.findByText(REGISTER_MESSAGES.deriving)).toHaveAttribute('role', 'status');

      // Success → sign-in screen with a confirmation.
      expect(await screen.findByRole('heading', { name: 'Login', level: 1 })).toBeTruthy();
      expect(screen.getByText(/Account created/)).toBeTruthy();

      expect(wire.map((r) => `${r.method} ${r.url} ${r.status}`)).toEqual(['POST /auth/register 201']);
      const body = JSON.parse(wire[0].body) as Record<string, string>;
      expect(Object.keys(body).sort()).toEqual(
        [
          'authProof',
          'email',
          'kdfParams',
          'salt',
          'username',
          'vaultKeyEncrypted',
          'vaultKeyIv',
          'vaultKeyTag',
          'verifierSecret',
        ].sort(),
      );
      const size = (b64: string) => Buffer.from(b64, 'base64').length;
      expect(size(body.salt)).toBe(16);
      expect(size(body.verifierSecret)).toBe(32);
      expect(size(body.authProof)).toBe(32);
      expect(size(body.vaultKeyIv)).toBe(12);
      expect(size(body.vaultKeyTag)).toBe(16);

      expectWireFreeOf(MASTER_PW);
      expectNothingPersisted();
    },
    SLOW,
  );

  it(
    'a second registration with the same email shows the fixed conflict message',
    async () => {
      const user = userEvent.setup();
      renderApp('/register');

      await user.type(screen.getByLabelText('Email'), EMAIL);
      await user.type(screen.getByLabelText('Username'), 'feopb1other');
      await user.type(screen.getByLabelText('Master password'), MASTER_PW);
      await user.type(screen.getByLabelText('Confirm master password'), MASTER_PW);
      await user.click(screen.getByRole('checkbox', { name: REGISTER_MESSAGES.acknowledge }));
      await user.click(screen.getByRole('button', { name: 'Create account' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(REGISTER_MESSAGES.conflict);
      expect(document.body.textContent).not.toContain('already exists for'); // no server text
      expect(wire.map((r) => r.status)).toEqual([409]);
      expectWireFreeOf(MASTER_PW);
    },
    SLOW,
  );
});

describe('FE-OPB-1: pm-v1 two-step unlock through the web UI (AC2, AC3)', () => {
  it(
    'signs in with prelogin then unlock; the unwrapped vault key is in memory only and is the account key',
    async () => {
      const user = userEvent.setup();
      renderApp('/login');

      await signIn(user, MASTER_PW);
      expect(await screen.findByText(AUTH_MESSAGES.deriving)).toHaveAttribute('role', 'status');
      expect(await screen.findByRole('heading', { name: 'Vault', level: 1 })).toBeTruthy();

      // Two steps, in order; the unlock body is exactly { identifier, authProof }.
      const authCalls = wire.filter((r) => r.url.startsWith('/auth/'));
      expect(authCalls.map((r) => `${r.method} ${r.url} ${r.status}`)).toEqual([
        'POST /auth/prelogin 200',
        'POST /auth/unlock 200',
      ]);
      expect(JSON.parse(authCalls[0].body)).toEqual({ identifier: EMAIL });
      expect(Object.keys(JSON.parse(authCalls[1].body)).sort()).toEqual(['authProof', 'identifier']);
      expectWireFreeOf(MASTER_PW);

      // The session holds a non-extractable AES-256-GCM CryptoKey…
      const vaultKey = probe.session?.vaultKey;
      expect(vaultKey).toBeInstanceOf(CryptoKey);
      expect(vaultKey!.extractable).toBe(false);
      expect(vaultKey!.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
      await expect(crypto.subtle.exportKey('raw', vaultKey!)).rejects.toThrow();

      // …and it is the account's vault key: the reference client flow from the
      // API test helpers (prelogin → derive → unlock → unwrap) yields a key
      // that decrypts what the UI's key encrypts.
      const reference = await clientUnlock(serverInstance, EMAIL, MASTER_PW, {
        remoteAddress: '198.51.100.7',
      });
      expect(reference.vaultKey).toBeDefined();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const probeText = new TextEncoder().encode('feopb1 vault key probe');
      const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, vaultKey!, probeText);
      const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, reference.vaultKey!, sealed);
      expect(new TextDecoder().decode(opened)).toBe('feopb1 vault key probe');

      expectNothingPersisted();
    },
    SLOW,
  );

  it(
    'lock clears the vault key; unlocking again restores it; sign-out clears it',
    async () => {
      const user = userEvent.setup();
      renderApp('/login');

      await signIn(user, MASTER_PW);
      await screen.findByRole('heading', { name: 'Vault', level: 1 });
      expect(probe.session?.vaultKey).toBeInstanceOf(CryptoKey);

      // Lock (header button) → /unlock, vault key gone.
      await user.click(screen.getByRole('button', { name: 'Lock vault' }));
      await screen.findByRole('heading', { name: 'Unlock', level: 1 });
      await waitFor(() => expect(probe.session?.vaultKey).toBeNull());
      expect(probe.session?.accessToken).toBeNull();

      // Unlock again → key back in memory.
      await signIn(user, MASTER_PW, 'Unlock');
      await screen.findByRole('heading', { name: 'Vault', level: 1 });
      expect(probe.session?.vaultKey).toBeInstanceOf(CryptoKey);

      // Sign out (user menu) → /login, vault key gone.
      await user.click(screen.getByRole('button', { name: 'Account' }));
      await user.click(screen.getByRole('button', { name: 'Sign out' }));
      await screen.findByRole('heading', { name: 'Login', level: 1 });
      await waitFor(() => expect(probe.session?.vaultKey).toBeNull());
      expect(probe.session?.active).toBe(false);
      expect(wire.filter((r) => r.url === '/auth/lock').map((r) => r.status)).toEqual([200, 200]);

      expectWireFreeOf(MASTER_PW);
      expectNothingPersisted();
    },
    SLOW,
  );

  it(
    'a wrong password shows one generic message (no server detail) and leaves no session',
    async () => {
      const user = userEvent.setup();
      renderApp('/login');

      await signIn(user, WRONG_PW);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(AUTH_MESSAGES.invalid);
      const unlock = wire.find((r) => r.url === '/auth/unlock');
      expect(unlock?.status).toBe(401);
      // The server's body ({ "error": "Invalid credentials" }) is never displayed.
      expect(document.body.textContent).not.toContain('Invalid credentials');
      expect(screen.getByLabelText('Master password')).toHaveValue('');
      expect(probe.session?.vaultKey).toBeNull();
      expect(probe.session?.active).toBe(false);

      expectWireFreeOf(WRONG_PW);
      expectNothingPersisted();
    },
    SLOW,
  );

  it(
    'an unknown account gets the same generic message (prelogin answers with stable fake parameters)',
    async () => {
      const user = userEvent.setup();
      renderApp('/login');

      await user.type(screen.getByLabelText('Email'), 'nobody-feopb1@example.test');
      await user.type(screen.getByLabelText('Master password'), MASTER_PW);
      await user.click(screen.getByRole('button', { name: 'Sign in' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(AUTH_MESSAGES.invalid);
      expect(wire.filter((r) => r.url.startsWith('/auth/')).map((r) => `${r.url} ${r.status}`)).toEqual([
        '/auth/prelogin 200',
        '/auth/unlock 401',
      ]);
    },
    SLOW,
  );
});


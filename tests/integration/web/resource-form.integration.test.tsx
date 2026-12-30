/**
 * @license
 * FE-003e (t_59303b60): create / edit resource form, full stack.
 *
 * Test type: integration — real Fastify server (createServer) + real SQLite +
 * the real web app (buildRoutes) rendered in jsdom, with the REAL pm-v1 unlock
 * (Argon2id via argon2-browser WASM, HKDF, vault-key unwrap) and the REAL
 * ADR-010 resource-secret encryption. global.fetch is routed to
 * server.inject(); every request is recorded.
 *
 * What the real server adds over the unit specs: it enforces the BE-RES-2
 * contract (client UUID v4 id, strict base64 sizes, per-vault IV uniqueness,
 * 409 on an existing id). These tests prove the form's bodies pass it, that a
 * lost create reply followed by a retry does not duplicate the resource, and
 * that a metadata-only edit and a password change are both accepted (no IV
 * reuse) and decrypt to what the user typed.
 *
 * FE-003i (t_c7258993): edits are optimistic. With the PATCH held before it
 * reaches the server, the vault already shows the new name; the real server
 * then commits it, or rejects it (a tag deleted while the form was open → 400)
 * and the vault rolls back to the stored name with a notice.
 *
 * AR-4: synthetic data only (example.test identities, generated passwords).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { act, configure, render, screen, waitFor } from '@testing-library/react';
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

import { decryptResourceSecret } from '../../../packages/crypto/src/client-derivation';
import { buildRoutes } from '../../../apps/web/src/routes';
import { useSession, type SessionContextValue } from '../../../apps/web/src/auth/SessionProvider';
import { FORM_MESSAGES } from '../../../apps/web/src/components/ResourceForm';
import { EDIT_MESSAGES } from '../../../apps/web/src/api/optimisticEdit';
import { createQueryClient } from '../../../apps/web/src/queryClient';
import {
  derivedAccount,
  registerAccount,
} from '../../../apps/services/api/tests/helpers/pm-v1-register';

// Sign-in runs a real Argon2id derivation (~1 s here).
configure({ asyncUtilTimeout: 30_000 });
const SLOW = 120_000;

const tmpDir = mkdtempSync(join(tmpdir(), 'pm-fe003e-'));
const dbPath = join(tmpDir, 'test.db');

// ── Fixtures (synthetic) ────────────────────────────────────────────────────────
const EMAIL = 'fe003e-user@example.test';
const MASTER_PW = 'fe003e-Synthetic-Master-Pw-2026';
const TYPED_PW = 'fe003e-typed-Pw-91';
const EDITED_PW = 'fe003e-edited-Pw-37';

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

  await registerAccount(
    serverInstance,
    await derivedAccount({ email: EMAIL, username: 'fe003euser', masterPassword: MASTER_PW }),
  );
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
  body: string;
  status: number;
}

let wire: WireRecord[] = [];
/** When set, the next matching request reaches the server but its reply is lost. */
let loseNextReply: ((method: string, url: string) => boolean) | null = null;
/** When set, the next matching request waits for `gate` before reaching the server. */
let holdNext: { match: (method: string, url: string) => boolean; gate: Promise<void> } | null = null;

/** Hold the next matching request; returns the function that lets it through. */
function hold(match: (method: string, url: string) => boolean): () => void {
  let release!: () => void;
  holdNext = { match, gate: new Promise<void>((resolve) => (release = resolve)) };
  return release;
}

function stubFetchForServer() {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof url === 'string' ? url : url.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : '';
    const headers = init?.headers ? Object.fromEntries(new Headers(init.headers)) : {};
    if (holdNext?.match(method, urlStr)) {
      const gate = holdNext.gate;
      holdNext = null;
      await gate; // the request has not reached the server yet
    }
    const res = await serverInstance.inject({
      method: method as 'GET' | 'POST' | 'PATCH',
      url: urlStr,
      payload: body ? JSON.parse(body) : undefined,
      headers,
    });
    wire.push({ method, url: urlStr, body, status: res.statusCode });
    if (loseNextReply?.(method, urlStr)) {
      loseNextReply = null;
      // The server committed; the client sees a proxy timeout instead.
      return new Response('', { status: 504 });
    }
    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

/** Direct API call with the session's token (setup and verification only). */
async function api<T>(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await serverInstance.inject({
    method,
    url,
    payload: payload as Record<string, unknown> | undefined,
    headers: { authorization: `Bearer ${probe.session!.accessToken}` },
  });
  const json = JSON.parse(res.body) as { body?: T } & T;
  return { status: res.statusCode, body: (json.body ?? json) as T };
}

interface ResourceWire {
  id: string;
  name: string;
  username: string | null;
  uri: string | null;
  description: string | null;
  type: string;
  folderId: string | null;
  tagIds: string[];
  secretCiphertext: string;
  secretIv: string;
  secretTag: string;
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

beforeEach(() => {
  wire = [];
  loseNextReply = null;
  holdNext = null;
  probe.session = null;
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', stubFetchForServer());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type User = ReturnType<typeof userEvent.setup>;

async function signIn(user: User) {
  await user.type(screen.getByLabelText('Email'), EMAIL);
  await user.type(screen.getByLabelText('Master password'), MASTER_PW);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Vault', level: 1 });
}

async function openNewResource(user: User) {
  await user.click(await screen.findByRole('link', { name: 'New resource' }));
  await screen.findByRole('heading', { name: 'New resource', level: 1 });
}

async function listResources(): Promise<ResourceWire[]> {
  return (await api<{ data: ResourceWire[] }>('GET', '/api/v1/resources?per_page=100')).body.data;
}

function blobOf(r: ResourceWire) {
  return { ciphertext: r.secretCiphertext, iv: r.secretIv, tag: r.secretTag };
}

function expectWireFreeOf(...secrets: string[]) {
  for (const rec of wire) {
    for (const secret of secrets) {
      expect(`${rec.url}\n${rec.body}`, `${rec.method} ${rec.url} leaks a password`).not.toContain(secret);
    }
  }
}

// Tests share the database and run in order.
describe('FE-003e: resource form against the real API', () => {
  it(
    'creates a resource with every field, a folder, tags and a generated password; the server stores the client id',
    async () => {
      const user = userEvent.setup();
      renderApp('/login');
      await signIn(user);

      // Setup through the API: one nested folder, two tags.
      const work = await api<{ id: string }>('POST', '/api/v1/folders', { name: 'Work' });
      const infra = await api<{ id: string }>('POST', '/api/v1/folders', { name: 'Infra', parentId: work.body.id });
      const prod = await api<{ id: string }>('POST', '/api/v1/tags', { name: 'prod' });
      await api('POST', '/api/v1/tags', { name: '2fa' });
      expect([work.status, infra.status, prod.status]).toEqual([201, 201, 201]);

      await openNewResource(user);
      await user.type(screen.getByLabelText(/^Name/), 'Mail');
      await user.type(screen.getByLabelText('Username'), 'mail-user');
      await user.type(screen.getByLabelText('URI'), 'https://mail.example.test');
      await user.type(screen.getByLabelText('Description'), 'Personal inbox');
      await user.selectOptions(screen.getByLabelText('Resource type'), 'password-and-description');
      await screen.findByRole('option', { name: 'Work / Infra' });
      await user.selectOptions(screen.getByLabelText('Folder'), infra.body.id);
      await user.click(await screen.findByRole('checkbox', { name: 'prod' }));

      await user.click(screen.getByRole('button', { name: 'Generate password' }));
      const generated = (screen.getByLabelText('Generated password') as HTMLInputElement).value;
      await user.click(screen.getByRole('button', { name: 'Fill form' }));
      expect(screen.getByLabelText(/^Password/)).toHaveValue(generated);

      wire = [];
      await user.click(screen.getByRole('button', { name: 'Create resource' }));
      await screen.findByRole('heading', { name: 'Vault', level: 1 });

      const posts = wire.filter((r) => r.method === 'POST' && r.url === '/api/v1/resources');
      expect(posts.map((p) => p.status)).toEqual([201]);
      const sentId = JSON.parse(posts[0].body).id as string;
      expectWireFreeOf(generated);

      const stored = (await api<ResourceWire>('GET', `/api/v1/resources/${sentId}`)).body;
      expect(stored).toMatchObject({
        id: sentId,
        name: 'Mail',
        username: 'mail-user',
        uri: 'https://mail.example.test',
        description: 'Personal inbox',
        type: 'password-and-description',
        folderId: infra.body.id,
        tagIds: [prod.body.id],
      });
      const vaultKey = probe.session!.vaultKey!;
      expect(await decryptResourceSecret(vaultKey, sentId, blobOf(stored))).toEqual({
        v: 1,
        password: generated,
      });
    },
    SLOW,
  );

  it(
    'a lost create reply, then a retry: the real server answers 409 /id, the form finds its own resource, no duplicate',
    async () => {
      const user = userEvent.setup();
      const router = renderApp('/login');
      await signIn(user);
      await openNewResource(user);
      await user.type(screen.getByLabelText(/^Name/), 'Bank');
      await user.type(screen.getByLabelText(/^Password/), TYPED_PW);

      wire = [];
      loseNextReply = (method, url) => method === 'POST' && url === '/api/v1/resources';
      await user.click(screen.getByRole('button', { name: 'Create resource' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(FORM_MESSAGES.unconfirmed);

      await user.click(screen.getByRole('button', { name: 'Create resource' }));
      await screen.findByRole('heading', { name: 'Edit resource', level: 1 });
      expect(await screen.findByText(FORM_MESSAGES.recovered)).toBeInTheDocument();

      const firstId = JSON.parse(wire[0].body).id as string;
      expect(wire.map((r) => `${r.method} ${r.url} ${r.status}`)).toEqual([
        'POST /api/v1/resources 201', // committed, reply lost (client saw 504)
        'POST /api/v1/resources 409', // same id → conflict
        `GET /api/v1/resources/${firstId} 200`, // it is ours: use it
        `GET /api/v1/resources/${firstId} 200`, // the edit page loads it
      ]);
      expect(router.state.location.pathname).toBe(`/resources/${firstId}`);
      expect(await screen.findByDisplayValue('Bank')).toBeInTheDocument();

      const banks = (await listResources()).filter((r) => r.name === 'Bank');
      expect(banks).toHaveLength(1);
      expect(await decryptResourceSecret(probe.session!.vaultKey!, firstId, blobOf(banks[0]))).toEqual({
        v: 1,
        password: TYPED_PW,
      });
      expectWireFreeOf(TYPED_PW);
    },
    SLOW,
  );

  it(
    'edits: a metadata-only save sends no secret and is accepted; a password change is accepted with a fresh IV',
    async () => {
      const user = userEvent.setup();
      const router = renderApp('/login');
      await signIn(user);
      const bank = (await listResources()).find((r) => r.name === 'Bank')!;

      // 1. Metadata only.
      await router.navigate(`/resources/${bank.id}`);
      const name = await screen.findByDisplayValue('Bank');
      await user.clear(name);
      await user.type(name, 'Bank (joint)');
      wire = [];
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await screen.findByRole('heading', { name: 'Vault', level: 1 });
      // FE-003i: the vault is shown before the PATCH settles; wait for it.
      await waitFor(() => expect(wire.find((r) => r.method === 'PATCH')).toBeDefined());
      const patch1 = wire.find((r) => r.method === 'PATCH')!;
      expect(patch1.status).toBe(200);
      expect(JSON.parse(patch1.body)).toEqual({ name: 'Bank (joint)' });
      const afterMeta = (await api<ResourceWire>('GET', `/api/v1/resources/${bank.id}`)).body;
      expect(afterMeta.secretIv).toBe(bank.secretIv);

      // 2. New password.
      await router.navigate(`/resources/${bank.id}`);
      await screen.findByDisplayValue('Bank (joint)');
      await user.type(screen.getByLabelText('New password'), EDITED_PW);
      wire = [];
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await screen.findByRole('heading', { name: 'Vault', level: 1 });
      await waitFor(() => expect(wire.find((r) => r.method === 'PATCH')).toBeDefined());
      const patch2 = wire.find((r) => r.method === 'PATCH')!;
      expect(patch2.status).toBe(200);
      expectWireFreeOf(EDITED_PW, TYPED_PW);

      const afterPw = (await api<ResourceWire>('GET', `/api/v1/resources/${bank.id}`)).body;
      expect(afterPw.secretIv).not.toBe(bank.secretIv);
      expect(afterPw.name).toBe('Bank (joint)');
      expect(await decryptResourceSecret(probe.session!.vaultKey!, bank.id, blobOf(afterPw))).toEqual({
        v: 1,
        password: EDITED_PW,
      });
      await waitFor(() => expect(localStorage.length + sessionStorage.length).toBe(0));
    },
    SLOW,
  );

  it(
    'FE-003i: an edit shows on the vault before the server has it; the real server commits it',
    async () => {
      const user = userEvent.setup();
      const router = renderApp('/login');
      await signIn(user);
      const bank = (await listResources()).find((r) => r.name === 'Bank (joint)')!;

      await router.navigate(`/resources/${bank.id}`);
      const name = await screen.findByDisplayValue('Bank (joint)');
      await user.clear(name);
      await user.type(name, 'Bank (shared)');
      wire = [];
      const release = hold((method) => method === 'PATCH');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      // The PATCH has not reached the server, yet the vault shows the new name.
      expect(await screen.findByRole('link', { name: 'Open Bank (shared)' })).toBeInTheDocument();
      expect(screen.getByText('Saving…')).toBeInTheDocument();
      expect((await api<ResourceWire>('GET', `/api/v1/resources/${bank.id}`)).body.name).toBe('Bank (joint)');

      await act(async () => release());
      await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull());
      expect(screen.getByRole('link', { name: 'Open Bank (shared)' })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
      expect((await api<ResourceWire>('GET', `/api/v1/resources/${bank.id}`)).body.name).toBe('Bank (shared)');
    },
    SLOW,
  );

  it(
    'FE-003i: the real server rejects an edit (tag deleted meanwhile): rolled back, with a notice',
    async () => {
      const user = userEvent.setup();
      const router = renderApp('/login');
      await signIn(user);
      const bank = (await listResources()).find((r) => r.name === 'Bank (shared)')!;
      const tags = (await api<{ data: Array<{ id: string; name: string }> }>('GET', '/api/v1/tags')).body.data;
      const twoFa = tags.find((t) => t.name === '2fa')!;

      await router.navigate(`/resources/${bank.id}`);
      const name = await screen.findByDisplayValue('Bank (shared)');
      await user.clear(name);
      await user.type(name, 'Bank (closed)');
      await user.click(await screen.findByRole('checkbox', { name: '2fa' }));
      // Someone deletes the tag while the form is open.
      expect((await api('DELETE', `/api/v1/tags/${twoFa.id}`)).status).toBe(200);

      wire = [];
      const release = hold((method) => method === 'PATCH');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      expect(await screen.findByRole('link', { name: 'Open Bank (closed)' })).toBeInTheDocument();

      await act(async () => release());
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(EDIT_MESSAGES.rejected('Bank (shared)'));
      expect(wire.find((r) => r.method === 'PATCH')!.status).toBe(400);
      expect(await screen.findByRole('link', { name: 'Open Bank (shared)' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Open Bank (closed)' })).toBeNull();
      expect((await api<ResourceWire>('GET', `/api/v1/resources/${bank.id}`)).body.name).toBe('Bank (shared)');
    },
    SLOW,
  );
});

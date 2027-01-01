/**
 * @license
 * FE-003k (t_8f8fb1fb): vault UI integration flows, full stack.
 *
 * Test type: integration — real Fastify server (createServer) + real SQLite +
 * the real web app (buildRoutes: guards, shell, sidebar, pages) rendered in
 * jsdom, with the REAL pm-v1 unlock (Argon2id via argon2-browser WASM) and the
 * REAL ADR-010 resource-secret encryption. global.fetch is routed to
 * server.inject(); every request is recorded, so each flow is checked on three
 * levels: what the user sees, what went over the wire, what the server stored.
 *
 * Flows (FE-003k acceptance criterion):
 *   1. Resource CRUD — create in the form, read in the list and the detail
 *      modal (Reveal decrypts), update in the edit form, delete. Here the delete
 *      is made by another client through the API (the UI delete is flow 7),
 *      and the test pins what the UI must do about it: the row goes on
 *      refresh, the edit page says not found.
 *   2. Folder CRUD on /folders — create (root + nested), rename, delete; the
 *      server re-parents the subfolders and the sidebar tree follows.
 *   3. Folder drag-drop in the sidebar tree — drop on a folder, drop on the
 *      tree background (root), and a drop into its own subfolder (no request).
 *   4. Tag assign on /tags — create, assign by name, remove, filter the vault
 *      from the sidebar, delete (stripped from the resource).
 *   5. Search — debounced, name/username/URI, case-insensitive, no-match,
 *      clear, ANDed with the tag filter.
 *   6. Generator → create — passphrase and custom-password options, "Fill
 *      form", and the stored ciphertext decrypts to the generated value; the
 *      generator in the edit form replaces the password.
 *   7. Delete in the UI (t_21e1cd4b) — cancel sends nothing; confirm from the
 *      detail window (tag filter on) and from the edit form; the server no
 *      longer lists the entries and the list, search and counts follow. Flow 1
 *      keeps the "deleted by another client" case.
 *
 * Each flow signs in as its own account, so the flows do not share vault data
 * and do not depend on their order. A second client of the same account (its
 * own pm-v1 unlock: token + vault key) seeds data before the app is rendered,
 * makes the "elsewhere" changes, and reads the server state back — so every
 * secret the app stores is checked to decrypt with the account's vault key.
 *
 * AR-4: synthetic data only (example.test identities, generated passwords).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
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

import {
  decryptResourceSecret,
  encryptResourceSecret,
} from '../../../packages/crypto/src/client-derivation';
import { buildRoutes } from '../../../apps/web/src/routes';
import { FORM_MESSAGES } from '../../../apps/web/src/components/ResourceForm';
import { CHARACTER_CLASSES } from '../../../apps/web/src/generator/generator';
import { createQueryClient } from '../../../apps/web/src/queryClient';
import {
  clientUnlock,
  derivedAccount,
  registerAccount,
} from '../../../apps/services/api/tests/helpers/pm-v1-register';

// Sign-in runs a real Argon2id derivation (~1 s here).
configure({ asyncUtilTimeout: 30_000 });
const SLOW = 120_000;

const tmpDir = mkdtempSync(join(tmpdir(), 'pm-fe003k-'));
const dbPath = join(tmpDir, 'test.db');

// ── Fixtures (synthetic) ────────────────────────────────────────────────────────
const MASTER_PW = 'fe003k-Synthetic-Master-Pw-2027';
const ACCOUNTS = {
  crud: 'fe003k-crud@example.test',
  folders: 'fe003k-folders@example.test',
  drag: 'fe003k-drag@example.test',
  tags: 'fe003k-tags@example.test',
  search: 'fe003k-search@example.test',
  generator: 'fe003k-generator@example.test',
  delete: 'fe003k-delete@example.test',
} as const;
type Account = keyof typeof ACCOUNTS;

const TYPED_PW = 'fe003k-typed-Pw-58';
const EDITED_PW = 'fe003k-edited-Pw-14';
const SEEDED_PW = 'fe003k-seeded-Pw-03';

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

  for (const [key, email] of Object.entries(ACCOUNTS)) {
    await registerAccount(
      serverInstance,
      await derivedAccount({ email, username: `fe003k${key}`, masterPassword: MASTER_PW }),
    );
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
  body: string;
  status: number;
}

/** This step's traffic: flows reset it (`wire = []`) to assert one step at a time. */
let wire: WireRecord[] = [];
/**
 * The whole test's traffic, sign-in included. Reset only in `beforeEach`, never
 * by a step, so `expectWireFreeOf` also sees the create POSTs of earlier steps.
 */
let allWire: WireRecord[] = [];

function stubFetchForServer() {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof url === 'string' ? url : url.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : '';
    const headers = init?.headers ? Object.fromEntries(new Headers(init.headers)) : {};
    const res = await serverInstance.inject({
      method: method as 'GET' | 'POST' | 'PATCH' | 'DELETE',
      url: urlStr,
      payload: body ? JSON.parse(body) : undefined,
      headers,
    });
    const rec = { method, url: urlStr, body, status: res.statusCode };
    wire.push(rec);
    allWire.push(rec);
    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

/** Writes the app sent (GET traffic left out), as "METHOD url status". */
function writes(): string[] {
  return wire.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.url} ${r.status}`);
}

/**
 * Another client of the same account (e.g. a second device): its own pm-v1
 * unlock, so its own access token and its own copy of the vault key. It seeds
 * data before the app is rendered and reads the server state back; it never
 * goes through the stubbed fetch, so it does not show in `wire`.
 */
interface OtherClient {
  token: string;
  vaultKey: CryptoKey;
}
let other: OtherClient | null = null;

async function connectOtherClient(account: Account): Promise<OtherClient> {
  const { unlock, vaultKey } = await clientUnlock(serverInstance, ACCOUNTS[account], MASTER_PW);
  expect(unlock.statusCode).toBe(200);
  other = { token: (unlock.json() as { accessToken: string }).accessToken, vaultKey: vaultKey! };
  return other;
}

/** Direct API call as the other client (setup and verification only). */
async function api<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await serverInstance.inject({
    method,
    url,
    payload: payload as Record<string, unknown> | undefined,
    headers: { authorization: `Bearer ${other!.token}` },
  });
  const json = JSON.parse(res.body) as { body?: T } & T;
  return { status: res.statusCode, body: (json.body ?? json) as T };
}

interface ResourceWire {
  id: string;
  name: string;
  username: string | null;
  uri: string | null;
  folderId: string | null;
  tagIds: string[];
  secretCiphertext: string;
  secretIv: string;
  secretTag: string;
}
interface FolderWire {
  id: string;
  name: string;
  parentId: string | null;
}
interface TagWire {
  id: string;
  name: string;
}

const getResource = async (id: string) => (await api<ResourceWire>('GET', `/api/v1/resources/${id}`)).body;
const listFolders = async () => (await api<{ data: FolderWire[] }>('GET', '/api/v1/folders')).body.data;
const listTags = async () => (await api<{ data: TagWire[] }>('GET', '/api/v1/tags')).body.data;
const listResources = async () =>
  (await api<{ data: ResourceWire[] }>('GET', '/api/v1/resources?per_page=100')).body.data;

async function createFolder(name: string, parentId: string | null = null): Promise<string> {
  const res = await api<{ id: string }>('POST', '/api/v1/folders', parentId ? { name, parentId } : { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

async function createTag(name: string): Promise<string> {
  const res = await api<{ id: string }>('POST', '/api/v1/tags', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

/**
 * Create a resource as another client would: a client UUID v4 id and the
 * password sealed under the session's real vault key (ADR-010).
 */
async function seedResource(
  name: string,
  extra: { username?: string; uri?: string; folderId?: string; tagIds?: string[] } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  const blob = await encryptResourceSecret(other!.vaultKey, id, { v: 1, password: SEEDED_PW });
  const res = await api('POST', '/api/v1/resources', {
    id,
    name,
    username: extra.username ?? null,
    uri: extra.uri ?? null,
    description: null,
    type: 'username-password-uri',
    folderId: extra.folderId ?? null,
    tagIds: extra.tagIds ?? [],
    secretCiphertext: blob.ciphertext,
    secretIv: blob.iv,
    secretTag: blob.tag,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return id;
}

async function decryptStored(id: string) {
  const r = await getResource(id);
  return decryptResourceSecret(other!.vaultKey, id, {
    ciphertext: r.secretCiphertext,
    iv: r.secretIv,
    tag: r.secretTag,
  });
}

/** No request of the whole test (not just the current step) carries a secret in its URL or body. */
function expectWireFreeOf(...secrets: string[]) {
  expect(allWire.length).toBeGreaterThan(0);
  for (const rec of allWire) {
    for (const secret of secrets) {
      expect(`${rec.url}\n${rec.body}`, `${rec.method} ${rec.url} leaks a password`).not.toContain(secret);
    }
  }
}

/** Let pending requests and renders run (used before asserting that nothing was sent). */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

// ── App rendering ───────────────────────────────────────────────────────────────
function renderApp() {
  const router = createMemoryRouter(buildRoutes(), { initialEntries: ['/login'] });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  wire = [];
  allWire = [];
  other = null;
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', stubFetchForServer());
  // Folder and tag deletes ask for a confirmation; the user accepts.
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type User = ReturnType<typeof userEvent.setup>;

/** Render the app at /login and sign in as `account`; resolves on the vault. */
async function signIn(account: Account) {
  const user = userEvent.setup();
  const router = renderApp();
  await user.type(screen.getByLabelText('Email'), ACCOUNTS[account]);
  await user.type(screen.getByLabelText('Master password'), MASTER_PW);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Vault', level: 1 });
  // The vault's first read has landed (the heading also shows while loading).
  await waitFor(() => expect(screen.queryByText('Loading resources…')).toBeNull());
  wire = []; // each flow asserts its own traffic, not the sign-in
  return { user, router };
}

/** Navigate with the shell's primary navigation, as a user would. */
async function goTo(user: User, label: 'Vault' | 'Folders' | 'Tags', heading = label) {
  const nav = screen.getByRole('navigation', { name: 'Primary' });
  await user.click(within(nav).getByRole('link', { name: label }));
  return screen.findByRole('heading', { name: heading, level: 1 });
}

const sidebar = () => screen.getByRole('complementary', { name: 'Vault navigation' });
const tree = () => within(sidebar()).getByRole('tree', { name: 'Folders' });
const folderRow = (name: string) =>
  within(tree()).getByText(name).closest('.folder-tree__row') as HTMLElement;
/** Sidebar root folders, in order (direct treeitems of the tree). */
const rootFolderNames = () =>
  Array.from(tree().querySelectorAll(':scope > [role="treeitem"]')).map(
    (li) => li.querySelector('.folder-tree__row')?.textContent?.trim() ?? '',
  );

/** Drag the sidebar folder `source` and drop it on `target` (a row, or the tree itself). */
function dragAndDrop(source: HTMLElement, target: HTMLElement) {
  const dataTransfer = {
    effectAllowed: 'move',
    dropEffect: 'move',
    setData: vi.fn(),
    getData: vi.fn(),
  } as unknown as DataTransfer;
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  fireEvent.dragEnd(source, { dataTransfer });
}

/** The vault's reads and saves have landed (nothing left to re-render it after the test moves on). */
async function vaultSettled() {
  await screen.findByRole('heading', { name: 'Vault', level: 1 });
  await waitFor(() => {
    expect(screen.queryByText('Loading resources…')).toBeNull();
    expect(screen.queryByText('Searching…')).toBeNull();
    expect(screen.queryByText('Saving…')).toBeNull();
  });
}

/** The vault table's resource names, in display order. */
function vaultNames(): string[] {
  return screen
    .queryAllByRole('link', { name: /^Open / })
    .map((a) => a.getAttribute('aria-label')!.replace(/^Open /, ''));
}

// ═══════════════════════════════════════════════════════════════════════════════
describe('FE-003k: vault flows against the real API', () => {
  it(
    '1. resource CRUD: create in the form → listed and revealed → edited → deleted elsewhere: gone on refresh, its edit page says not found',
    async () => {
      await connectOtherClient('crud');
      const { user, router } = await signIn('crud');
      expect(screen.getByText('No resources yet.')).toBeInTheDocument();

      // ── Create ──
      await user.click(screen.getByRole('link', { name: 'New resource' }));
      await screen.findByRole('heading', { name: 'New resource', level: 1 });
      await user.type(screen.getByLabelText(/^Name/), 'Forum');
      await user.type(screen.getByLabelText('Username'), 'forum-user');
      await user.type(screen.getByLabelText('URI'), 'https://forum.example.test');
      await user.type(screen.getByLabelText(/^Password/), TYPED_PW);
      await user.click(screen.getByRole('button', { name: 'Create resource' }));
      await screen.findByRole('heading', { name: 'Vault', level: 1 });

      const post = wire.find((r) => r.method === 'POST' && r.url === '/api/v1/resources')!;
      expect(post.status).toBe(201);
      const id = JSON.parse(post.body).id as string;

      // ── Read: list row, then the detail modal decrypts on Reveal ──
      expect(await screen.findByRole('link', { name: 'Open Forum' })).toBeInTheDocument();
      const row = screen.getByRole('link', { name: 'Open Forum' }).closest('tr')!;
      expect(within(row).getByText('forum-user')).toBeInTheDocument();
      expect(within(row).getByText('https://forum.example.test')).toBeInTheDocument();
      expect(screen.queryByText(TYPED_PW)).toBeNull(); // the list never shows a secret

      await user.click(screen.getByRole('button', { name: 'View Forum' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(await within(dialog).findByRole('button', { name: 'Reveal password' }));
      expect(await within(dialog).findByText(TYPED_PW)).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.queryByText(TYPED_PW)).toBeNull(); // dropped with the modal

      // ── Update: rename + new password from the edit form ──
      await user.click(screen.getByRole('link', { name: 'Edit Forum' }));
      const name = await screen.findByDisplayValue('Forum');
      await user.clear(name);
      await user.type(name, 'Forum (old)');
      await user.type(screen.getByLabelText('New password'), EDITED_PW);
      wire = [];
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      expect(await screen.findByRole('link', { name: 'Open Forum (old)' })).toBeInTheDocument();
      await waitFor(() => expect(writes()).toEqual([`PATCH /api/v1/resources/${id} 200`]));
      await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull());
      expect((await getResource(id)).name).toBe('Forum (old)');
      expect(await decryptStored(id)).toEqual({ v: 1, password: EDITED_PW });

      // ── Delete by another client (the UI's own delete is flow 7) ──
      expect((await api('DELETE', `/api/v1/resources/${id}`)).status).toBe(200);
      await user.click(screen.getByRole('button', { name: 'Refresh resource list' }));
      expect(await screen.findByText('No resources yet.')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Open Forum (old)' })).toBeNull();

      await act(() => router.navigate(`/resources/${id}`));
      expect(await screen.findByText(FORM_MESSAGES.notFound)).toBeInTheDocument();

      expectWireFreeOf(TYPED_PW, EDITED_PW);
      expect(localStorage.length + sessionStorage.length).toBe(0);
    },
    SLOW,
  );

  it(
    '2. folder CRUD on /folders: create (root + nested), rename, delete; the server re-parents the subfolder and the sidebar tree follows',
    async () => {
      await connectOtherClient('folders');
      const { user } = await signIn('folders');
      await goTo(user, 'Folders');
      const nameField = screen.getByLabelText('Folder name');

      // ── Create a root folder, then a folder inside it ──
      await user.type(nameField, 'Projects');
      await user.click(screen.getByRole('button', { name: 'Create folder' }));
      const list = await screen.findByRole('list', { name: 'Your folders' });
      expect(await within(list).findByText('Projects')).toBeInTheDocument();
      const projects = (await listFolders()).find((f) => f.name === 'Projects')!;
      expect(projects.parentId).toBeNull();

      await user.type(screen.getByLabelText('Folder name'), 'Alpha');
      await user.selectOptions(screen.getByLabelText('Parent folder'), projects.id);
      await user.click(screen.getByRole('button', { name: 'Create folder' }));
      expect(await within(list).findByText('Projects / Alpha')).toBeInTheDocument();
      const alpha = (await listFolders()).find((f) => f.name === 'Alpha')!;
      expect(alpha.parentId).toBe(projects.id);

      // The sidebar tree shows the same folders (shared ['folders'] query).
      await waitFor(() => expect(rootFolderNames()).toEqual(['Projects']));
      await user.click(within(tree()).getByRole('button', { name: 'Expand Projects' }));
      expect(within(tree()).getByText('Alpha')).toBeInTheDocument();

      // ── Rename ──
      await user.click(screen.getByRole('button', { name: 'Rename folder Projects' }));
      const rename = screen.getByLabelText('New name for Projects');
      await user.clear(rename);
      await user.type(rename, 'Clients');
      await user.click(screen.getByRole('button', { name: 'Save name' }));
      expect(await within(list).findByText('Clients / Alpha')).toBeInTheDocument();
      expect((await listFolders()).find((f) => f.id === projects.id)!.name).toBe('Clients');
      await waitFor(() => expect(rootFolderNames()).toEqual(['Clients']));

      // ── Delete: the server moves the subfolder to the root ──
      await user.click(screen.getByRole('button', { name: 'Delete folder Clients' }));
      expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('"Clients"'));
      await waitFor(() => expect(within(list).queryByText(/Clients/)).toBeNull());
      expect(within(list).getByText('Alpha')).toBeInTheDocument();
      const after = await listFolders();
      expect(after.map((f) => [f.name, f.parentId])).toEqual([['Alpha', null]]);
      await waitFor(() => expect(rootFolderNames()).toEqual(['Alpha']));

      expect(writes()).toEqual([
        'POST /api/v1/folders 201',
        'POST /api/v1/folders 201',
        `PATCH /api/v1/folders/${projects.id} 200`,
        `DELETE /api/v1/folders/${projects.id} 200`,
      ]);
    },
    SLOW,
  );

  it(
    '3. folder drag-drop in the sidebar: a drop on a folder re-parents it; a drop into its own subfolder sends nothing; a drop on the tree background moves it to the root',
    async () => {
      await connectOtherClient('drag');
      const home = await createFolder('Home');
      const office = await createFolder('Office');
      const desk = await createFolder('Desk', office);
      await seedResource('Router', { folderId: desk });
      const { user } = await signIn('drag');
      await waitFor(() => expect(rootFolderNames()).toEqual(['Home', 'Office']));
      const routerRow = (await screen.findByRole('link', { name: 'Open Router' })).closest('tr')!;
      await waitFor(() => expect(within(routerRow).getByText('Desk')).toBeInTheDocument());

      // ── Drop "Office" on "Home" ──
      wire = [];
      dragAndDrop(folderRow('Office'), folderRow('Home'));
      await waitFor(() => expect(writes()).toEqual([`PATCH /api/v1/folders/${office} 200`]));
      expect(JSON.parse(wire.find((r) => r.method === 'PATCH')!.body)).toEqual({ parentId: home });
      expect((await listFolders()).find((f) => f.id === office)!.parentId).toBe(home);
      await waitFor(() => expect(rootFolderNames()).toEqual(['Home']));
      await user.click(within(tree()).getByRole('button', { name: 'Expand Home' }));
      await user.click(within(tree()).getByRole('button', { name: 'Expand Office' }));
      expect(within(tree()).getByText('Desk')).toBeInTheDocument();

      // ── Drop "Office" into its own subfolder "Desk": a cycle, nothing is sent ──
      wire = [];
      dragAndDrop(folderRow('Office'), folderRow('Desk'));
      await settle();
      expect(writes()).toEqual([]);
      expect((await listFolders()).find((f) => f.id === office)!.parentId).toBe(home);

      // ── Drop "Office" on the tree background: back to the vault root ──
      dragAndDrop(folderRow('Office'), tree());
      await waitFor(() => expect(writes()).toEqual([`PATCH /api/v1/folders/${office} 200`]));
      expect(JSON.parse(wire.find((r) => r.method === 'PATCH')!.body)).toEqual({ parentId: null });
      expect((await listFolders()).find((f) => f.id === office)!.parentId).toBeNull();
      await waitFor(() => expect(rootFolderNames()).toEqual(['Home', 'Office']));

      // Moving folders never touches the resources inside them.
      expect((await getResource((await listResources())[0].id)).folderId).toBe(desk);
      expect(within(screen.getByRole('link', { name: 'Open Router' }).closest('tr')!).getByText('Desk')).toBeInTheDocument();
    },
    SLOW,
  );

  it(
    '4. tag assign on /tags: create in the UI, assign two by name, remove one; the sidebar tag filters the vault; deleting the tag strips it from the resource',
    async () => {
      await connectOtherClient('tags');
      await seedResource('Alpha Mail');
      const bankId = await seedResource('Beta Bank');
      const { user } = await signIn('tags');
      expect(vaultNames().sort()).toEqual(['Alpha Mail', 'Beta Bank']);
      await goTo(user, 'Tags');

      // ── Create two tags ──
      for (const name of ['work', 'finance']) {
        await user.type(screen.getByLabelText('Name'), name);
        await user.click(screen.getByRole('button', { name: 'Create tag' }));
        expect(await within(screen.getByRole('list', { name: 'Tags' })).findByText(name)).toBeInTheDocument();
      }
      const byName = new Map((await listTags()).map((t) => [t.name, t.id]));
      const work = byName.get('work')!;
      const finance = byName.get('finance')!;

      // ── Assign both to "Beta Bank" by name ──
      await user.click(await screen.findByRole('button', { name: /Beta Bank/ }));
      wire = [];
      await user.type(screen.getByLabelText(/Add tags by name/), 'Work, finance');
      await user.click(screen.getByRole('button', { name: 'Assign' }));
      const bankTags = () => screen.getByRole('list', { name: 'Tags for Beta Bank' });
      await waitFor(() => expect(within(bankTags()).getAllByRole('listitem')).toHaveLength(2));
      expect(writes()).toEqual([`PATCH /api/v1/resources/${bankId} 200`]);
      expect(JSON.parse(wire.find((r) => r.method === 'PATCH')!.body)).toEqual({ tagIds: [work, finance] });
      expect((await getResource(bankId)).tagIds.sort()).toEqual([work, finance].sort());

      // ── Remove "finance" ──
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Remove finance from Beta Bank' })).toBeEnabled(),
      );
      wire = [];
      await user.click(screen.getByRole('button', { name: 'Remove finance from Beta Bank' }));
      await waitFor(() => expect(within(bankTags()).getAllByRole('listitem')).toHaveLength(1));
      expect(JSON.parse(wire.find((r) => r.method === 'PATCH')!.body)).toEqual({ tagIds: [work] });
      expect((await getResource(bankId)).tagIds).toEqual([work]);

      // ── The sidebar tag filters the vault (server-side filter[tag]) ──
      wire = [];
      const filters = within(sidebar()).getByRole('list', { name: 'Filter by tag' });
      await user.click(within(filters).getByRole('button', { name: 'work' }));
      await screen.findByRole('heading', { name: 'Vault', level: 1 });
      await waitFor(() => expect(vaultNames()).toEqual(['Beta Bank']));
      expect(wire.some((r) => r.method === 'GET' && r.url.includes(`filter[tag]=${work}`))).toBe(true);
      expect(within(filters).getByRole('button', { name: 'work' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(screen.getByRole('list', { name: 'Tags for Beta Bank' })).getByText('work')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Clear tag filter' }));
      await waitFor(() => expect(vaultNames().sort()).toEqual(['Alpha Mail', 'Beta Bank']));

      // ── Delete "work": gone from the server, the resource and the sidebar ──
      await goTo(user, 'Tags');
      wire = [];
      await user.click(screen.getByRole('button', { name: 'Delete tag work' }));
      expect(window.confirm).toHaveBeenCalled();
      await waitFor(() => expect(writes()).toEqual([`DELETE /api/v1/tags/${work} 200`]));
      await waitFor(() =>
        expect(within(screen.getByRole('list', { name: 'Tags' })).queryByText('work')).toBeNull(),
      );
      expect((await listTags()).map((t) => t.name)).toEqual(['finance']);
      expect((await getResource(bankId)).tagIds).toEqual([]);
      await waitFor(() =>
        expect(within(sidebar()).queryByRole('button', { name: 'work' })).toBeNull(),
      );
    },
    SLOW,
  );

  it(
    '5. search: debounced, server-side, name/username/URI, case-insensitive; no match; clear restores; ANDed with the tag filter',
    async () => {
      await connectOtherClient('search');
      const infra = await createTag('infra');
      await seedResource('Gitlab', { username: 'devops-admin', uri: 'https://git.example.test', tagIds: [infra] });
      await seedResource('Chat', { username: 'chat-bot', uri: 'https://devops.example.test' });
      await seedResource('DevOps wiki', { username: 'reader', uri: 'https://wiki.example.test', tagIds: [infra] });
      await seedResource('Payroll', { username: 'hr-admin', uri: 'https://pay.example.test' });
      const { user } = await signIn('search');
      expect(vaultNames()).toHaveLength(4);
      const search = screen.getByRole('searchbox', { name: 'Search' });

      // ── Typing: requests wait for the term to settle ──
      wire = [];
      await user.type(search, 'DEVOPS');
      await waitFor(() => expect(vaultNames().sort()).toEqual(['Chat', 'DevOps wiki', 'Gitlab']));
      expect(screen.getByText(/3 resources matching “DEVOPS”/)).toBeInTheDocument();
      const searches = wire
        .filter((r) => r.method === 'GET' && r.url.startsWith('/api/v1/resources?'))
        .map((r) => new URLSearchParams(r.url.split('?')[1]))
        .filter((q) => q.has('filter[search]'));
      expect(searches.length).toBeGreaterThan(0);
      expect(searches.length).toBeLessThan('DEVOPS'.length); // not one request per keystroke
      expect(searches[searches.length - 1].get('filter[search]')).toBe('DEVOPS');

      // ── No match ──
      await user.clear(search);
      await user.type(search, 'nomatch-zz');
      expect(await screen.findByText('No resources match “nomatch-zz”.')).toBeInTheDocument();

      // ── Clear restores the whole vault ──
      await user.click(screen.getByRole('button', { name: 'Clear search' }));
      await waitFor(() => expect(vaultNames()).toHaveLength(4));
      expect(search).toHaveValue('');

      // ── Search AND tag filter ──
      await user.click(within(sidebar()).getByRole('button', { name: 'infra' }));
      await waitFor(() => expect(vaultNames().sort()).toEqual(['DevOps wiki', 'Gitlab']));
      wire = [];
      await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'admin');
      await waitFor(() => expect(vaultNames()).toEqual(['Gitlab']));
      expect(
        wire.some((r) => {
          if (r.method !== 'GET' || !r.url.startsWith('/api/v1/resources?')) return false;
          const q = new URLSearchParams(r.url.split('?')[1]);
          return q.get('filter[search]') === 'admin' && q.get('filter[tag]') === infra;
        }),
      ).toBe(true);
      expect(screen.getByText(/1 resource tagged “infra” matching “admin”/)).toBeInTheDocument();
      expectWireFreeOf(SEEDED_PW);
    },
    SLOW,
  );

  it(
    '6. generator → create: passphrase and custom-password options fill the form; the server stores ciphertext that decrypts to the generated value; the edit form generator replaces it',
    async () => {
      await connectOtherClient('generator');
      const { user } = await signIn('generator');

      // ── Passphrase: 5 words, "." separator ──
      await user.click(screen.getByRole('link', { name: 'New resource' }));
      await screen.findByRole('heading', { name: 'New resource', level: 1 });
      await user.type(screen.getByLabelText(/^Name/), 'Wifi');
      await user.click(screen.getByRole('button', { name: 'Generate password' }));
      await user.click(screen.getByRole('radio', { name: 'Passphrase' }));
      const words = screen.getByLabelText('Number of words');
      await user.clear(words);
      await user.type(words, '5');
      await user.selectOptions(screen.getByLabelText('Separator'), 'Period (.)');
      const passphrase = (screen.getByLabelText('Generated passphrase') as HTMLInputElement).value;
      expect(passphrase.split('.')).toHaveLength(5);
      expect(passphrase).toMatch(/^[a-z-]+(\.[a-z-]+){4}$/);
      await user.click(screen.getByRole('button', { name: 'Fill form' }));
      expect(screen.getByLabelText(/^Password/)).toHaveValue(passphrase);

      wire = [];
      await user.click(screen.getByRole('button', { name: 'Create resource' }));
      await vaultSettled();
      const wifiPost = wire.find((r) => r.method === 'POST' && r.url === '/api/v1/resources')!;
      expect(wifiPost.status).toBe(201);
      const wifiId = JSON.parse(wifiPost.body).id as string;
      expect(await decryptStored(wifiId)).toEqual({ v: 1, password: passphrase });

      // ── Password: 40 characters, no symbols ──
      await user.click(await screen.findByRole('link', { name: 'New resource' }));
      await screen.findByRole('heading', { name: 'New resource', level: 1 });
      await user.type(screen.getByLabelText(/^Name/), 'Server');
      await user.click(screen.getByRole('button', { name: 'Generate password' }));
      const length = screen.getByLabelText('Length');
      await user.clear(length);
      await user.type(length, '40');
      await user.click(screen.getByRole('checkbox', { name: CHARACTER_CLASSES.symbols.label }));
      const password = (screen.getByLabelText('Generated password') as HTMLInputElement).value;
      expect(password).toMatch(/^[A-Za-z0-9]{40}$/);
      await user.click(screen.getByRole('button', { name: 'Fill form' }));

      wire = [];
      await user.click(screen.getByRole('button', { name: 'Create resource' }));
      await vaultSettled();
      const serverPost = wire.find((r) => r.method === 'POST' && r.url === '/api/v1/resources')!;
      const serverId = JSON.parse(serverPost.body).id as string;
      expect(await decryptStored(serverId)).toEqual({ v: 1, password });

      // ── Generator in the edit form: "Fill form" replaces the stored password ──
      await user.click(await screen.findByRole('link', { name: 'Edit Server' }));
      await screen.findByDisplayValue('Server');
      await user.click(screen.getByRole('button', { name: 'Generate password' }));
      const replacement = (screen.getByLabelText('Generated password') as HTMLInputElement).value;
      expect(replacement).not.toBe(password);
      await user.click(screen.getByRole('button', { name: 'Fill form' }));
      expect(screen.getByLabelText('New password')).toHaveValue(replacement);
      wire = [];
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await screen.findByRole('heading', { name: 'Vault', level: 1 });
      await waitFor(() => expect(writes()).toEqual([`PATCH /api/v1/resources/${serverId} 200`]));
      await vaultSettled();
      expect(await decryptStored(serverId)).toEqual({ v: 1, password: replacement });

      expectWireFreeOf(passphrase, password, replacement);
      expect(localStorage.length + sessionStorage.length).toBe(0);
    },
    SLOW,
  );

  it(
    '7. delete in the UI (t_21e1cd4b): cancel sends nothing; confirm from the detail window and from the edit form deletes server-side; list, search, tag filter and count follow without a reload',
    async () => {
      await connectOtherClient('delete');
      const work = await createTag('work');
      const mail = await seedResource('Mail', { username: 'mail-user', tagIds: [work] });
      const maps = await seedResource('Maps', { username: 'maps-user', tagIds: [work] });
      const wiki = await seedResource('Wiki', { username: 'wiki-user' });
      const { user } = await signIn('delete');
      expect(vaultNames()).toEqual(['Mail', 'Maps', 'Wiki']);
      const count = () => document.querySelector('.vault-count')!;
      const status = () => document.querySelector('.vault-status')!;

      // ── Cancel (Escape) in the detail window: nothing is sent ──
      await user.click(screen.getByRole('button', { name: 'View Wiki' }));
      const detail = await screen.findByRole('dialog', { name: 'Wiki' });
      await user.click(within(detail).getByRole('button', { name: 'Delete' }));
      expect(screen.getByRole('alertdialog', { name: 'Delete “Wiki”?' })).toBeInTheDocument();
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      await user.click(within(detail).getByRole('button', { name: 'Close' }));
      await settle();
      expect(writes()).toEqual([]);
      expect((await api('GET', `/api/v1/resources/${wiki}`)).status).toBe(200);

      // ── Confirm in the detail window, with the tag filter on ──
      await user.click(within(sidebar()).getByRole('button', { name: 'work' }));
      await waitFor(() => expect(count()).toHaveTextContent('2 resources tagged “work”'));
      wire = [];
      await user.click(screen.getByRole('button', { name: 'View Mail' }));
      const mailDetail = await screen.findByRole('dialog', { name: 'Mail' });
      await user.click(within(mailDetail).getByRole('button', { name: 'Delete' }));
      await user.click(
        within(screen.getByRole('alertdialog', { name: 'Delete “Mail”?' })).getByRole('button', {
          name: 'Delete',
        }),
      );
      await waitFor(() => expect(count()).toHaveTextContent('1 resource tagged “work”'));
      expect(vaultNames()).toEqual(['Maps']);
      expect(status()).toHaveTextContent('“Mail” was deleted.');
      expect(writes()).toEqual([`DELETE /api/v1/resources/${mail} 200`]);
      expect((await api('GET', `/api/v1/resources/${mail}`)).status).toBe(404);
      // The server no longer lists it, with or without the filter.
      expect((await listResources()).map((r) => r.name)).toEqual(['Maps', 'Wiki']);

      // ── Search: the deleted entry is not found ──
      await user.click(screen.getByRole('button', { name: 'Clear tag filter' }));
      await waitFor(() => expect(vaultNames()).toEqual(['Maps', 'Wiki']));
      await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'ma');
      await waitFor(() => expect(count()).toHaveTextContent('1 resource matching “ma”'));
      expect(vaultNames()).toEqual(['Maps']);
      await user.click(screen.getByRole('button', { name: 'Clear search' }));
      await vaultSettled();

      // ── Confirm from the edit form ──
      await user.click(await screen.findByRole('link', { name: 'Edit Maps' }));
      await screen.findByDisplayValue('Maps');
      wire = [];
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      await user.click(
        within(screen.getByRole('alertdialog', { name: 'Delete “Maps”?' })).getByRole('button', {
          name: 'Delete',
        }),
      );
      await screen.findByRole('heading', { name: 'Vault', level: 1 });
      await vaultSettled();
      await waitFor(() => expect(status()).toHaveTextContent('“Maps” was deleted.'));
      await waitFor(() => expect(vaultNames()).toEqual(['Wiki']));
      expect(count()).toHaveTextContent('1 resource');
      expect(writes()).toEqual([`DELETE /api/v1/resources/${maps} 200`]);
      expect((await listResources()).map((r) => r.name)).toEqual(['Wiki']);

      expectWireFreeOf(SEEDED_PW);
      expect(localStorage.length + sessionStorage.length).toBe(0);
    },
    SLOW,
  );
});

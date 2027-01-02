/**
 * QA probe — t_9bf1a659: security verification of the browser CSV import (ADR-014),
 * against PR #297 (t_810a63ad). Throw-away probe kept as evidence; copied into
 * tests/e2e/web/ only for the run (see tests/evidence/t_9bf1a659/reproduce.sh).
 *
 *   Q1  1,000-entry Chrome import: full network capture (URL, headers, body) — no
 *       password/note in clear, POST body keys = what a manual create sends, every
 *       secret triple decrypts under the account key; storage (local, session,
 *       IndexedDB content, Cache Storage, cookies), console, DOM; served CSP equals
 *       the SEC-001 constant, no `securitypolicyviolation`; duration; JS heap before
 *       / after; heap snapshot searched for the run's secret marker after the
 *       report and after leaving the screen (Chromium only: CDP).
 *   Q2  hostile files: 10,000 rows, 5,000 rows, 5 MiB + 1, broken UTF-8, UTF-16,
 *       unterminated / misplaced quote, unknown header, empty, binary, one huge
 *       line of commas; then a formula/XSS file imported and read back verbatim.
 *   Q3  ambiguous outcomes: server commits but the client sees 503 / a dropped
 *       connection → row failed (status / no answer) → Retry: same id → 409 → GET
 *       → recovered, no duplicate; peak creates in flight = 4 under a slow server.
 *   Q4  Lock during the import: no create starts after the lock; after unlock the
 *       notice gives the count the server holds; nothing in storage.
 *   Q5  an imported note survives a password change made in the edit form (§3).
 */

import type { CDPSession, Page, Request } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { decryptResourceSecret } from '../../../packages/crypto/src/client-derivation';
import { chromeExportCsv, firefoxExportCsv } from '../../../apps/web/src/import/browserCsvFixtures';
import { WEB_CONTENT_SECURITY_POLICY } from '../../../apps/web/csp';
import { test, expect } from './support/fixtures';
import type { SeedSession, StoredResourceDTO } from './support/api';
import { syntheticName, uniqueSuffix } from './support/synthetic';

const FILE_LABEL = 'CSV file exported from Firefox or Chrome';
test.use({ actionTimeout: 30_000 });

function log(line: string) {
  // eslint-disable-next-line no-console
  console.log(`QA-PROBE ${line}`);
}

/** Random run marker; every password and note of the run contains it, nothing else does. */
function runMarker(): string {
  const b = new Uint8Array(6);
  globalThis.crypto.getRandomValues(b);
  return `QzK${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
}
function secretOf(marker: string, label: string): string {
  const b = new Uint8Array(8);
  globalThis.crypto.getRandomValues(b);
  return `${marker}-${label}-${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
}

interface Wire {
  method: string;
  url: string;
  headers: string;
  body: string;
  t: number;
}
function recordWire(page: Page): Wire[] {
  const seen: Wire[] = [];
  page.on('request', (req: Request) => {
    seen.push({ method: req.method(), url: req.url(), headers: JSON.stringify(req.headers()), body: req.postData() ?? '', t: Date.now() });
  });
  return seen;
}
function recordConsole(page: Page): string[] {
  const lines: string[] = [];
  page.on('console', (msg) => lines.push(`${msg.type()}: ${msg.text()}`));
  page.on('pageerror', (err) => lines.push(`pageerror: ${String(err)}`));
  return lines;
}
async function recordCsp(page: Page): Promise<string[]> {
  const v: string[] = [];
  await page.exposeBinding('__qaCsp', (_s, d: string) => v.push(d));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __qaCsp?: (d: string) => void }).__qaCsp?.(`${e.effectiveDirective} ${e.blockedURI}`);
    });
  });
  return v;
}

async function pickBytes(page: Page, buffer: Buffer, name = 'passwords.csv') {
  await page.getByLabel(FILE_LABEL).setInputFiles({ name, mimeType: 'text/csv', buffer });
}

/** Whole browser-side persistence, as text: Web Storage, IndexedDB records, Cache Storage, cookies. */
async function browserPersistence(page: Page): Promise<string> {
  const inPage = await page.evaluate(async () => {
    const dump = (s: Storage) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i) as string)}`);
    const idb: string[] = [];
    try {
      const dbs = (await indexedDB.databases?.()) ?? [];
      for (const d of dbs) {
        if (!d.name) continue;
        const db = await new Promise<IDBDatabase>((res, rej) => {
          const r = indexedDB.open(d.name as string);
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        for (const store of Array.from(db.objectStoreNames)) {
          const all = await new Promise<unknown[]>((res) => {
            const q = db.transaction(store).objectStore(store).getAll();
            q.onsuccess = () => res(q.result);
            q.onerror = () => res([]);
          });
          idb.push(`${d.name}/${store}: ${JSON.stringify(all)}`);
        }
        db.close();
      }
    } catch (e) {
      idb.push(`<idb error ${String(e)}>`);
    }
    let caches_: string[] = [];
    try {
      caches_ = await caches.keys();
    } catch {
      caches_ = ['<no caches>'];
    }
    return { local: dump(localStorage), session: dump(sessionStorage), idb, caches: caches_, cookie: document.cookie };
  });
  const cookies = await page.context().cookies();
  return JSON.stringify({ ...inPage, contextCookies: cookies.map((c) => `${c.name}=${c.value}`) });
}

async function payloadOf(session: SeedSession, resource: StoredResourceDTO) {
  return decryptResourceSecret(session.vaultKey, resource.id, {
    ciphertext: resource.secretCiphertext,
    iv: resource.secretIv,
    tag: resource.secretTag,
  });
}

async function heapUsed(cdp: CDPSession): Promise<number> {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
  return usedSize;
}

/** Count occurrences of `needle` in a full heap snapshot (strings table included), after a forced GC. */
async function heapSnapshotHits(cdp: CDPSession, needle: string, save?: string): Promise<{ hits: number; bytes: number; labels: string }> {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const chunks: string[] = [];
  const onChunk = (p: { chunk: string }) => chunks.push(p.chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
  const snap = chunks.join('');
  if (save && process.env.QA_SNAPSHOT_DIR) writeFileSync(`${process.env.QA_SNAPSHOT_DIR}/${save}.heapsnapshot`, snap);
  const labels = [...new Set(snap.match(new RegExp(`${needle}-[a-z]+\\d+`, 'g')) ?? [])].map((s) => s.slice(needle.length + 1));
  return { hits: snap.split(needle).length - 1, bytes: snap.length, labels: labels.slice(0, 20).join(',') };
}

const ALLOWED_CREATE_KEYS = ['id', 'name', 'username', 'uri', 'description', 'type', 'folderId', 'tagIds', 'secretCiphertext', 'secretIv', 'secretTag'].sort();

// ─── Q1 ──────────────────────────────────────────────────────────────────────

test('Q1 1,000 entries: network, storage, console, CSP, duration, memory', async ({ page, ui, seed, browserName }) => {
  test.setTimeout(600_000);
  const M = runMarker();
  const tag = `q1${uniqueSuffix(3)}`;
  const session = await seed.seedAccount();
  const N = Number(process.env.QA_Q1_N ?? 1000);
  const fmt = (n: number) => n.toLocaleString('en-US');
  const notesN = Math.ceil(N / 10);
  const rows = Array.from({ length: N }, (_, i) => ({
    name: syntheticName(`${tag}-e${i}`),
    url: `https://${tag}-s${i}.example.test/login`,
    username: `user${i}`,
    password: secretOf(M, `pw${i}`),
    note: i % 10 === 0 ? `recovery ${secretOf(M, `note${i}`)}` : '',
  }));
  const csv = chromeExportCsv(rows);
  log(`Q1 ${browserName} csv bytes=${Buffer.byteLength(csv)} rows=${N} notes=${rows.filter((r) => r.note).length}`);

  const wire = recordWire(page);
  const consoleLines = recordConsole(page);
  const csp = await recordCsp(page);
  const docCsp: string[] = [];
  page.on('response', (r) => {
    if (r.request().resourceType() === 'document') docCsp.push(r.headers()['content-security-policy'] ?? '<none>');
  });
  const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await ui.openShellRoute(page, '/import');
  const heapBefore = cdp ? await heapUsed(cdp) : -1;

  const tPick = Date.now();
  await pickBytes(page, Buffer.from(csv, 'utf8'));
  await expect(page.getByRole('heading', { name: '2. Check and confirm' })).toBeVisible({ timeout: 60_000 });
  const tPreview = Date.now();
  await expect(page.locator('dl.import-summary')).toContainText(`Entries in the file${fmt(N)}`);
  const previewHtml = await page.content();
  expect(previewHtml.includes(M), 'preview DOM holds a password/note').toBe(false);
  // Positive control for the heap search: while the preview is up, the rows must be in memory.
  const snapPreview = cdp ? await heapSnapshotHits(cdp, M) : null;
  if (snapPreview) log(`Q1 chromium heap-snapshot marker hits on the preview (positive control)=${snapPreview.hits}`);

  const wireBeforeImport = wire.length;
  const tStart = Date.now();
  await page.getByRole('button', { name: `Import ${fmt(N)} entries` }).click();
  await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible({ timeout: 480_000 });
  const tEnd = Date.now();
  await expect(page.getByText(`${fmt(N)} entries imported.`, { exact: false })).toBeVisible();
  await expect(page.getByText(`${fmt(notesN)} notes were stored encrypted`)).toBeVisible();
  log(`Q1 ${browserName} parse+vault-check+preview ms=${tPreview - tPick} import ms=${tEnd - tStart} per-entry ms=${((tEnd - tStart) / N).toFixed(1)}`);

  const heapAfterReport = cdp ? await heapUsed(cdp) : -1;
  const snapReport = cdp ? await heapSnapshotHits(cdp, M, `report-${M}`) : null;

  // Network: every request of the run.
  const imp = wire.slice(wireBeforeImport);
  const posts = imp.filter((w) => w.method === 'POST' && new URL(w.url).pathname === '/api/v1/resources');
  const others = imp.filter((w) => !(w.method === 'POST' && new URL(w.url).pathname === '/api/v1/resources'));
  log(`Q1 ${browserName} requests total=${wire.length} during-import=${imp.length} POST/resources=${posts.length} other-during-import=${others.map((o) => `${o.method} ${new URL(o.url).pathname}`).join(' | ')}`);
  expect(posts).toHaveLength(N);
  const origins = new Set(wire.map((w) => new URL(w.url).origin));
  log(`Q1 ${browserName} origins=${[...origins].join(',')}`);
  expect(origins.size).toBe(1);
  let leaks = 0;
  for (const w of wire) if (w.url.includes(M) || w.body.includes(M) || w.headers.includes(M)) leaks += 1;
  log(`Q1 ${browserName} requests carrying the marker (URL/headers/body)=${leaks}`);
  expect(leaks).toBe(0);
  const keySets = new Set(posts.map((p) => Object.keys(JSON.parse(p.body)).sort().join(',')));
  log(`Q1 ${browserName} POST key sets=${[...keySets].join(' / ')}`);
  expect([...keySets]).toEqual([ALLOWED_CREATE_KEYS.join(',')]);
  const descs = new Set(posts.map((p) => JSON.stringify(JSON.parse(p.body).description)));
  expect([...descs]).toEqual(['null']);

  // Every stored entry decrypts to its row under the account key (AAD = id).
  const listed = await seed.listResources(session, 'per_page=100&page=1');
  const all: StoredResourceDTO[] = [];
  for (let p = 1; p <= 11; p++) {
    const page_ = (await seed.listResources(session, `per_page=100&page=${p}`)) as StoredResourceDTO[];
    all.push(...page_);
    if (page_.length < 100) break;
  }
  expect(listed.length).toBe(Math.min(100, N));
  log(`Q1 ${browserName} server holds ${all.length} resources`);
  expect(all).toHaveLength(N);
  const byName = new Map(rows.map((r) => [r.name, r]));
  const postedById = new Map(posts.map((p) => [JSON.parse(p.body).id as string, JSON.parse(p.body)]));
  let ok = 0;
  for (const r of all) {
    const row = byName.get(r.name)!;
    const sent = postedById.get(r.id);
    expect(sent, 'stored id is one the client posted').toBeTruthy();
    const stored = { ...r, secretCiphertext: sent.secretCiphertext, secretIv: sent.secretIv, secretTag: sent.secretTag } as StoredResourceDTO;
    const payload = await payloadOf(session, stored);
    expect(payload).toEqual(row.note ? { v: 1, password: row.password, notes: row.note } : { v: 1, password: row.password });
    // AAD binds the id: the same blob under another id must not decrypt.
    if (ok < 3) {
      const other = all.find((x) => x.id !== r.id)!;
      await expect(decryptResourceSecret(session.vaultKey, other.id, { ciphertext: sent.secretCiphertext, iv: sent.secretIv, tag: sent.secretTag })).rejects.toBeTruthy();
    }
    ok += 1;
  }
  log(`Q1 ${browserName} decrypted from the wire bodies ok=${ok}/${N}; id-swap refused x3`);

  // Storage, console, DOM, CSP.
  const persisted = await browserPersistence(page);
  log(`Q1 ${browserName} persistence=${persisted.length > 400 ? persisted.slice(0, 400) + '…' : persisted}`);
  expect(persisted.includes(M)).toBe(false);
  expect(JSON.parse(persisted)).toMatchObject({ local: [], session: [] });
  const reportHtml = await page.content();
  expect(reportHtml.includes(M)).toBe(false);
  log(`Q1 ${browserName} console lines=${consoleLines.length} with marker=${consoleLines.filter((l) => l.includes(M)).length} pageerrors=${consoleLines.filter((l) => l.startsWith('pageerror')).length}`);
  expect(consoleLines.filter((l) => l.includes(M))).toEqual([]);
  expect(consoleLines.filter((l) => l.startsWith('pageerror'))).toEqual([]);
  log(`Q1 ${browserName} document CSP headers=${JSON.stringify([...new Set(docCsp)])} violations=${csp.length}`);
  expect([...new Set(docCsp)]).toEqual([WEB_CONTENT_SECURITY_POLICY]);
  expect(csp).toEqual([]);

  // Leave the screen, then look for the marker in the heap again.
  await page.getByRole('link', { name: 'Go to the vault' }).click();
  await expect(page.locator('.vault-count')).toHaveText(new RegExp(`^(${N}|${fmt(N)}) resources$`), { timeout: 60_000 });
  if (cdp) {
    const heapAfterLeave = await heapUsed(cdp);
    const snapLeave = await heapSnapshotHits(cdp, M);
    log(`Q1 chromium heap used MB before=${(heapBefore / 1e6).toFixed(1)} afterReport=${(heapAfterReport / 1e6).toFixed(1)} afterLeave=${(heapAfterLeave / 1e6).toFixed(1)}`);
    log(`Q1 chromium heap-snapshot marker hits: onReport=${snapReport?.hits} [${snapReport?.labels}] (snapshot ${(snapReport!.bytes / 1e6).toFixed(1)} MB) afterLeave=${snapLeave.hits} [${snapLeave.labels}] (snapshot ${(snapLeave.bytes / 1e6).toFixed(1)} MB)`);
  }
});

// ─── Q2 ──────────────────────────────────────────────────────────────────────

test('Q2 hostile files are refused or handled, no crash; formulas / markup stored and shown verbatim', async ({ page, ui, seed, browserName }) => {
  test.setTimeout(600_000);
  const M = runMarker();
  const tag = `q2${uniqueSuffix(3)}`;
  const session = await seed.seedAccount();
  const consoleLines = recordConsole(page);
  await page.addInitScript(() => {
    (window as unknown as { __qaXss: number }).__qaXss = 0;
  });
  await page.goto('/login');
  await ui.signIn(page, session.account);
  await ui.openShellRoute(page, '/import');

  const chromeRows = (n: number) =>
    chromeExportCsv(Array.from({ length: n }, (_, i) => ({ name: `${tag}-${i}`, url: `https://${tag}-${i}.example.test`, username: `u${i}`, password: secretOf(M, `h${i}`) })));
  const header = 'name,url,username,password,note\n';
  const cases: Array<{ id: string; buf: () => Buffer; expect: 'error' | 'preview'; expectText?: string }> = [
    { id: 'rows-10000', buf: () => Buffer.from(chromeRows(10_000)), expect: 'error' },
    { id: 'rows-5001', buf: () => Buffer.from(chromeRows(5_001)), expect: 'error' },
    { id: 'rows-5000', buf: () => Buffer.from(chromeRows(5_000)), expect: 'preview' },
    { id: 'size-5MiB+1', buf: () => { const b = Buffer.alloc(5 * 1024 * 1024 + 1, 0x61); Buffer.from(header).copy(b); return b; }, expect: 'error' },
    { id: 'utf8-broken', buf: () => Buffer.concat([Buffer.from(`${header}${tag}-a,https://${tag}.example.test,u,${secretOf(M, 'b')}`), Buffer.from([0xc3, 0x28, 0xff, 0xfe]), Buffer.from(',\n')]), expect: 'error' },
    { id: 'utf16le-bom', buf: () => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${header}${tag}-a,https://${tag}.example.test,u,${secretOf(M, 'c')},\n`, 'utf16le')]), expect: 'error' },
    { id: 'unterminated-quote', buf: () => Buffer.from(`${header}${tag}-a,https://${tag}.example.test,u,"${secretOf(M, 'd')},\n${tag}-b,https://x.example.test,u,p,\n`), expect: 'error' },
    { id: 'misplaced-quote', buf: () => Buffer.from(`${header}${tag}-a,https://${tag}.example.test,u,ab"${secretOf(M, 'e')}",\n`), expect: 'error' },
    { id: 'unknown-header', buf: () => Buffer.from(`login,site,secret\n${tag},https://${tag}.example.test,${secretOf(M, 'f')}\n`), expect: 'error' },
    { id: 'empty', buf: () => Buffer.alloc(0), expect: 'error' },
    { id: 'binary-64KiB', buf: () => { const b = Buffer.alloc(65536); globalThis.crypto.getRandomValues(b); return b; }, expect: 'error' },
    { id: 'commas-4MiB-one-line', buf: () => Buffer.from(header + ','.repeat(4 * 1024 * 1024) + '\n'), expect: 'preview' },
    { id: 'quoted-newlines-storm', buf: () => Buffer.from(header + `${tag}-q,https://${tag}.example.test,u,"${secretOf(M, 'g')}","` + '\r\n'.repeat(1_500_000) + '"\n'), expect: 'preview' },
    // The parser choices confirmed in comment 1818 (t_3867a774), seen through the screen.
    { id: '1818-3-duplicate-read-column', buf: () => Buffer.from(`name,url,username,password,password\n${tag},https://${tag}.example.test,u,${secretOf(M, 'i')},${secretOf(M, 'j')}\n`), expect: 'error' },
    { id: '1818-4-blank-lines-not-counted', buf: () => Buffer.from(chromeRows(5_000).replace(/\n/g, '\n\n')), expect: 'preview', expectText: 'Entries in the file5,000' },
    { id: '1818-1-android-url-name', buf: () => Buffer.from(`${header},android://qa${tag}@com.example.app/,u,${secretOf(M, 'k')},\n`), expect: 'preview', expectText: `android://qa${tag}@com.example.app/` },
    { id: '1818-2-column-count', buf: () => Buffer.from(`${header}${tag},https://${tag}.example.test,u,${secretOf(M, 'l')}\n`), expect: 'preview', expectText: 'row 1: expected 5 columns, found 4' },
  ];

  for (const c of cases) {
    const buf = c.buf();
    const t0 = Date.now();
    await pickBytes(page, buf, `${c.id}.csv`);
    let outcome: string;
    if (c.expect === 'error') {
      const err = page.locator('.field__error[role="alert"]');
      await expect(err).toBeVisible({ timeout: 60_000 });
      outcome = `error "${await err.textContent()}"`;
      expect(outcome.includes(M), `${c.id}: error message echoes a value`).toBe(false);
    } else {
      await expect(page.getByRole('heading', { name: '2. Check and confirm' })).toBeVisible({ timeout: 120_000 });
      const summary = (await page.locator('dl.import-summary').textContent()) ?? '';
      const det = page.locator('details.import-details');
      const detText = (await det.count()) > 0 ? ((await det.first().textContent()) ?? '') : '<no invalid-row list>';
      outcome = `preview "${summary.replace(/\s+/g, ' ')}" invalid-details="${detText}"`.slice(0, 400);
      expect((await page.content()).includes(M), `${c.id}: preview DOM holds a secret`).toBe(false);
      if (c.expectText) {
        const details = page.locator('details.import-details');
        if ((await details.count()) > 0) await details.first().locator('summary').click();
        await expect(page.getByRole('main')).toContainText(c.expectText);
        outcome += ` [found "${c.expectText}"]`;
      }
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByRole('heading', { name: '1. Choose the file' })).toBeVisible();
    }
    log(`Q2 ${browserName} ${c.id} bytes=${buf.length} ms=${Date.now() - t0} -> ${outcome}`);
  }

  // Formula injection + markup: imported as data, stored verbatim, shown as text.
  const hostile = [
    { name: `=HYPERLINK("https://${tag}-evil.example.test","click")`, url: `https://${tag}-f1.example.test`, username: '@SUM(1+1)*cmd|\' /C calc\'!A0', password: `=1+1${secretOf(M, 'f1')}` },
    { name: `+${tag}-plus`, url: `https://${tag}-f2.example.test`, username: '-2+3', password: `-${secretOf(M, 'f2')}`, note: `=cmd|' /C calc'!A0 ${secretOf(M, 'fn')}` },
    { name: `<img src=x onerror="window.__qaXss=1">${tag}`, url: 'javascript:window.__qaXss=2', username: '<script>window.__qaXss=3</script>', password: secretOf(M, 'f3') },
    { name: `${tag}-data`, url: 'data:text/html,<script>window.__qaXss=4</script>', username: 'dataurl', password: secretOf(M, 'f4') },
  ];
  await pickBytes(page, Buffer.from(chromeExportCsv(hostile)));
  await expect(page.getByRole('heading', { name: '2. Check and confirm' })).toBeVisible();
  const table = page.getByRole('region', { name: 'Entries in the file' });
  await expect(table.locator('a')).toHaveCount(0);
  await expect(table.locator('img, script')).toHaveCount(0);
  await page.getByRole('button', { name: 'Import 4 entries' }).click();
  await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible();
  const stored = (await seed.listResources(session, 'per_page=100')) as StoredResourceDTO[];
  expect(stored).toHaveLength(4);
  for (const h of hostile) {
    const r = stored.find((s) => s.name === h.name.trim());
    expect(r, `stored verbatim: ${h.name}`).toBeTruthy();
    expect(r!.username).toBe(h.username);
    expect(r!.uri).toBe(h.url);
    const { resource } = await seed.readResourceSecret(session, r!.id);
    const payload = await payloadOf(session, resource);
    expect(payload).toEqual(h.note ? { v: 1, password: h.password, notes: h.note } : { v: 1, password: h.password });
  }
  await page.getByRole('link', { name: 'Go to the vault' }).click();
  await expect(page.locator('.vault-count')).toHaveText('4 resources');
  const main = page.getByRole('main');
  const links = await main.locator('a[href^="javascript:"], a[href^="data:"]').count();
  const injected = await main.locator('img[src="x"], script').count();
  const xss = await page.evaluate(() => (window as unknown as { __qaXss: number }).__qaXss);
  // Open the detail of the javascript: entry too.
  await page.getByRole('link', { name: `Open ${hostile[2].name}`, exact: true }).click();
  await expect(page).toHaveURL(/\/resources\/[^/]+$/);
  await expect(page.getByRole('textbox', { name: 'URI', exact: true })).toHaveValue(hostile[2].url);
  const dlgLinks = await page.locator('a[href^="javascript:"], a[href^="data:"]').count();
  const xss2 = await page.evaluate(() => (window as unknown as { __qaXss: number }).__qaXss);
  log(`Q2 ${browserName} formula/markup: stored verbatim 4/4; vault js/data links=${links} injected nodes=${injected} detail js/data links=${dlgLinks} __qaXss=${xss}/${xss2}`);
  expect([links, injected, dlgLinks, xss, xss2]).toEqual([0, 0, 0, 0, 0]);
  log(`Q2 ${browserName} console with marker=${consoleLines.filter((l) => l.includes(M)).length} pageerrors=${consoleLines.filter((l) => l.startsWith('pageerror')).length}`);
  expect(consoleLines.filter((l) => l.includes(M) || l.startsWith('pageerror'))).toEqual([]);
});

// ─── Q3 ──────────────────────────────────────────────────────────────────────

test('Q3 committed-but-failed creates: retry reuses the id, 409 → GET recovers, no duplicate; ≤ 4 in flight', async ({ page, ui, seed, browserName }) => {
  test.setTimeout(300_000);
  const M = runMarker();
  const tag = `q3${uniqueSuffix(3)}`;
  const session = await seed.seedAccount();
  const N = 24;
  const entries = Array.from({ length: N }, (_, i) => ({ url: `https://${tag}-s${i}.example.test/`, username: `u${i}`, password: secretOf(M, `p${i}`) }));
  const lost503 = `${tag}-s5.example.test`;
  const lostDrop = `${tag}-s11.example.test`;
  let inFlight = 0;
  let peak = 0;
  const once = new Set<string>();
  const log3: string[] = [];
  await page.route('**/api/v1/resources**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'GET' && path !== '/api/v1/resources') {
      log3.push(`GET ${path.split('/').pop()}`);
      return route.continue();
    }
    if (req.method() !== 'POST') return route.continue();
    const body = JSON.parse(req.postData() ?? '{}') as { id: string; name: string };
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    try {
      await new Promise((r) => setTimeout(r, 250));
      const response = await route.fetch();
      log3.push(`POST ${body.name} ${body.id} -> server ${response.status()}`);
      if ((body.name === lost503 || body.name === lostDrop) && !once.has(body.name)) {
        once.add(body.name);
        if (body.name === lost503) {
          await route.fulfill({ status: 503, contentType: 'text/plain', body: 'upstream gone' });
        } else {
          await route.abort('connectionreset');
        }
        return;
      }
      await route.fulfill({ response });
    } finally {
      inFlight -= 1;
    }
  });
  await page.goto('/login');
  await ui.signIn(page, session.account);
  await ui.openShellRoute(page, '/import');
  await pickBytes(page, Buffer.from(firefoxExportCsv(entries)));
  await page.getByRole('button', { name: `Import ${N} entries` }).click();
  await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible({ timeout: 120_000 });
  const reportText = (await page.locator('.import-page__error').first().textContent()) ?? '';
  log(`Q3 ${browserName} first run report: ${reportText.replace(/\s+/g, ' ')}`);
  await expect(page.getByText(`${N - 2} entries imported.`)).toBeVisible();
  expect(reportText).toContain('server answered 503');
  expect(reportText).toContain('no answer from the server');
  expect(reportText.includes(M)).toBe(false);
  const serverAfterFirst = (await seed.listResources(session, 'per_page=100')).length;
  await page.getByRole('button', { name: 'Retry the 2 failed entries' }).click();
  await expect(page.getByText(`${N} entries imported.`)).toBeVisible({ timeout: 60_000 });
  const listed = await seed.listResources(session, 'per_page=100');
  const attempts = log3.filter((l) => l.includes(lost503) || l.includes(lostDrop));
  log(`Q3 ${browserName} server count after first run=${serverAfterFirst} (the 2 "failed" rows were committed) after retry=${listed.length}; peak in flight=${peak}`);
  for (const a of attempts) log(`Q3 ${browserName}   ${a}`);
  const gets = log3.filter((l) => l.startsWith('GET '));
  log(`Q3 ${browserName} GET by id after 409: ${gets.join(', ')}`);
  expect(serverAfterFirst).toBe(N);
  expect(listed).toHaveLength(N);
  expect(new Set(listed.map((r) => r.name)).size).toBe(N);
  const ids503 = attempts.filter((a) => a.includes(lost503)).map((a) => a.split(' ')[2]);
  const idsDrop = attempts.filter((a) => a.includes(lostDrop)).map((a) => a.split(' ')[2]);
  expect(new Set(ids503).size).toBe(1);
  expect(new Set(idsDrop).size).toBe(1);
  expect(attempts.filter((a) => a.endsWith('409'))).toHaveLength(2);
  expect(gets.sort()).toEqual([ids503[0], idsDrop[0]].map((i) => `GET ${i}`).sort());
  expect(peak).toBe(4);
});

// ─── Q4 ──────────────────────────────────────────────────────────────────────

test('Q4 Lock during the import stops it: no create starts after the lock; notice = server count', async ({ page, ui, seed, browserName }) => {
  test.setTimeout(300_000);
  const M = runMarker();
  const tag = `q4${uniqueSuffix(3)}`;
  const session = await seed.seedAccount();
  const N = 60;
  const entries = Array.from({ length: N }, (_, i) => ({ url: `https://${tag}-s${i}.example.test/`, username: `u${i}`, password: secretOf(M, `p${i}`) }));
  const starts: number[] = [];
  const statuses: string[] = [];
  // When the PAGE issues each create (fetch wrapper), not when the route sees it (route latency).
  await page.addInitScript(() => {
    const w = window as unknown as { __qaPostAt: number[] };
    w.__qaPostAt = [];
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
      if (method === 'POST' && /\/api\/v1\/resources$/.test(new URL(url, location.href).pathname)) w.__qaPostAt.push(Date.now());
      return orig(input, init);
    };
  });
  let settled = 0;
  await page.route('**/api/v1/resources', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.continue();
    starts.push(Date.now());
    await new Promise((r) => setTimeout(r, 400));
    const response = await route.fetch().catch((e) => {
      statuses.push(`fetch-error:${String(e).slice(0, 40)}`);
      return null;
    });
    if (!response) return route.abort().catch(() => undefined);
    statuses.push(String(response.status()));
    await route.fulfill({ response }).catch(() => undefined);
    settled += 1;
  });
  await page.goto('/login');
  await ui.signIn(page, session.account);
  await ui.openShellRoute(page, '/import');
  await pickBytes(page, Buffer.from(firefoxExportCsv(entries)));
  await page.getByRole('button', { name: `Import ${N} entries` }).click();
  await expect.poll(() => settled, { timeout: 30_000 }).toBeGreaterThanOrEqual(8);
  // The lock moment as the page sees it (capture-phase click listener, same wall clock).
  await page.evaluate(() => {
    document.addEventListener(
      'click',
      (e) => {
        const b = (e.target as Element | null)?.closest('button');
        if (b && b.getAttribute('aria-label') === 'Lock vault') (window as unknown as { __qaLockAt: number }).__qaLockAt = Date.now();
      },
      true,
    );
    // The moment the app leaves the screen (router replaceState/pushState to /unlock or /login).
    for (const fn of ['replaceState', 'pushState'] as const) {
      const orig = history[fn].bind(history);
      history[fn] = (data: unknown, unused: string, url?: string | URL | null) => {
        if (url && /\/(unlock|login)$/.test(String(url))) (window as unknown as { __qaNavAt: number }).__qaNavAt ??= Date.now();
        return orig(data, unused, url);
      };
    }
  });
  await page.getByRole('button', { name: 'Lock vault' }).click();
  await page.waitForURL(/\/(unlock|login)$/, { timeout: 30_000 });
  const tUrl = Date.now();
  const tLock = await page.evaluate(() => (window as unknown as { __qaLockAt?: number }).__qaLockAt ?? -1);
  const tNav = await page.evaluate(() => (window as unknown as { __qaNavAt?: number }).__qaNavAt ?? -1);
  expect(tLock).toBeGreaterThan(0);
  expect(tNav).toBeGreaterThan(0);
  const startedAtLock = starts.filter((t) => t <= tLock).length;
  const landed = new URL(page.url()).pathname;
  await page.waitForTimeout(2_000);
  const issued = await page.evaluate(() => (window as unknown as { __qaPostAt: number[] }).__qaPostAt);
  const startedInLockWindow = issued.filter((t) => t > tLock && t <= tNav).length;
  const startedAfter = issued.filter((t) => t > tNav).length;
  log(`Q4 ${browserName} POST issue offsets (page fetch) vs lock click (ms): ${issued.map((t) => t - tLock).join(',')} ; route-receipt offsets: ${starts.map((t) => t - tLock).join(',')} ; app navigated at +${tNav - tLock} (Playwright saw the URL at +${tUrl - tLock}) ; issued between click and navigation=${startedInLockWindow}`);
  expect(issued.length).toBe(starts.length);
  const persisted = await browserPersistence(page);
  const serverCount = (await seed.listResources(session, 'per_page=100')).length;
  log(`Q4 ${browserName} started before lock=${startedAtLock} started after the app left the screen=${startedAfter} total POSTs=${starts.length} server count=${serverCount} landed=${landed} persistence-has-marker=${persisted.includes(M)}`);
  log(`Q4 ${browserName} server answers to the POSTs, in order: ${statuses.join(',')}`);
  expect(startedAfter).toBe(0);
  expect(persisted.includes(M)).toBe(false);
  await ui.signIn(page, session.account);
  const notice = page.locator('.import-notice');
  const noticeVisible = await notice.isVisible().catch(() => false);
  const noticeText = noticeVisible ? ((await notice.textContent()) ?? '') : '<no notice>';
  log(`Q4 ${browserName} notice after unlock: ${noticeText.replace(/\s+/g, ' ').slice(0, 300)}`);
  expect(noticeText).toContain(`${serverCount} of ${N} entries imported`);
  expect(noticeText.includes(M)).toBe(false);
});

// ─── Q5 ──────────────────────────────────────────────────────────────────────

test('Q5 an imported note survives a password change in the edit form (ADR-014 §3)', async ({ page, ui, seed, browserName }) => {
  test.setTimeout(180_000);
  const M = runMarker();
  const tag = `q5${uniqueSuffix(3)}`;
  const session = await seed.seedAccount();
  const row = { name: syntheticName(`${tag}-n`), url: `https://${tag}.example.test`, username: 'noteuser', password: secretOf(M, 'old'), note: `pin ${secretOf(M, 'note')}` };
  await page.goto('/login');
  await ui.signIn(page, session.account);
  await ui.openShellRoute(page, '/import');
  await pickBytes(page, Buffer.from(chromeExportCsv([row])));
  await page.getByRole('button', { name: 'Import 1 entry' }).click();
  await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible();
  const [r] = await seed.listResources(session, 'per_page=100');
  const before = await payloadOf(session, (await seed.readResourceSecret(session, r.id)).resource);
  expect(before).toEqual({ v: 1, password: row.password, notes: row.note });
  await page.getByRole('link', { name: 'Go to the vault' }).click();
  await page.getByRole('link', { name: `Edit ${row.name}`, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Edit resource' })).toBeVisible();
  const newPw = secretOf(M, 'new');
  await page.getByRole('textbox', { name: 'New password', exact: true }).fill(newPw);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(/\/vault$/);
  await expect.poll(async () => (await payloadOf(session, (await seed.readResourceSecret(session, r.id)).resource)).password, { timeout: 15_000 }).toBe(newPw);
  const after = await payloadOf(session, (await seed.readResourceSecret(session, r.id)).resource);
  log(`Q5 ${browserName} payload keys before=${Object.keys(before).join(',')} after=${Object.keys(after).join(',')} notes kept=${after.notes === row.note} password changed=${after.password === newPw}`);
  expect(after).toEqual({ v: 1, password: newPw, notes: row.note });
});

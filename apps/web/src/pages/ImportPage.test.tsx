/**
 * Import screen — ADR-014 (t_810a63ad). Drives the real route table against a
 * fetch stub (ImportPage.testHarness.ts) with a real vault key: every created
 * secret is decrypted here to prove what was sealed.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decryptResourceSecret } from '@password-manager/crypto/client'
import {
  chromeExportCsv,
  firefoxExportCsv,
  syntheticImportSecret,
} from '../import/browserCsvFixtures'
import { IMPORT_MESSAGES } from '../import/importMessages'
import { useImportNoticeStore } from '../stores/importNoticeStore'
import {
  createImportHarness,
  csvFile,
  HARNESS_FOLDERS,
  renderImport,
  type ImportHarness,
} from './ImportPage.testHarness'

const FILE_LABEL = IMPORT_MESSAGES.fileLabel

type Body = Record<string, unknown>

function blobOf(body: Body) {
  return {
    ciphertext: body.secretCiphertext as string,
    iv: body.secretIv as string,
    tag: body.secretTag as string,
  }
}

async function opened(h: ImportHarness, body: Body) {
  return decryptResourceSecret(h.vaultKey, body.id as string, blobOf(body))
}

async function pick(user: ReturnType<typeof renderImport>['user'], text: string) {
  const input = (await screen.findByLabelText(FILE_LABEL)) as HTMLInputElement
  await user.upload(input, csvFile(text))
  return input
}

/** Everything a user could read or a script could scrape from the page. */
function pageText(): string {
  const values = Array.from(document.querySelectorAll('input, select, textarea')).map(
    (el) => (el as HTMLInputElement).value,
  )
  return `${document.body.innerHTML}\n${values.join('\n')}`
}

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = []

beforeEach(() => {
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m),
  )
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  act(() => useImportNoticeStore.getState().dismiss())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** No console call carries any of `secrets` (SEC-001 Vector 4, ADR-014 §5.1). */
function expectConsoleFreeOf(secrets: string[]) {
  const logged = consoleSpies.flatMap((spy) => spy.mock.calls.flat().map((a) => String(a)))
  for (const s of secrets) {
    for (const line of logged) expect(line).not.toContain(s)
  }
}

describe('ImportPage — file, preview, confirm, progress, report (ADR-014)', () => {
  it('is linked from the settings screen', async () => {
    const h = await createImportHarness()
    const { user, router } = renderImport(h, '/settings')
    await user.click(
      await screen.findByRole('link', { name: 'Import passwords from Firefox or Chrome' }),
    )
    expect(router.state.location.pathname).toBe('/import')
    expect(await screen.findByRole('heading', { level: 1, name: 'Import passwords' })).toBeTruthy()
  })

  it('previews a Chrome export: format, counts, rows and invalid rows — never a password or a note (§5.3)', async () => {
    const pw1 = syntheticImportSecret()
    const pw2 = syntheticImportSecret()
    const note = `note-${syntheticImportSecret()}`
    const h = await createImportHarness({
      existing: [{ name: 'Old', uri: 'https://dup.example.test', username: 'me' }],
    })
    const { user } = renderImport(h)
    const input = await pick(
      user,
      chromeExportCsv([
        {
          name: 'Mail',
          url: 'https://mail.example.test/login',
          username: 'alice',
          password: pw1,
          note,
        },
        { name: 'Dup', url: 'https://dup.example.test/x', username: 'ME', password: pw2 },
        { name: 'Again', url: 'https://mail.example.test/other', username: 'alice' },
        { name: 'Broken', url: 'https://b.example.test', username: 'u', password: '' },
      ]),
    )

    expect(await screen.findByRole('heading', { name: '2. Check and confirm' })).toBeTruthy()
    const summary = screen.getByText('Format').closest('dl') as HTMLElement
    expect(summary.textContent).toContain('Chrome export')
    expect(summary.textContent).toContain('Entries in the file4')
    expect(summary.textContent).toContain('New1')
    expect(summary.textContent).toContain(
      'Duplicates2 (1 already in your vault, 1 repeated in the file)',
    )
    expect(summary.textContent).toContain('Invalid rows1')
    expect(screen.getByText('row 4: password empty')).toBeTruthy()

    const table = screen.getByRole('table')
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.textContent)
    expect(rows).toEqual([
      '1Mailalicehttps://mail.example.test/loginNew',
      '2DupMEhttps://dup.example.test/xAlready in your vault (skipped)',
      '3Againalicehttps://mail.example.test/otherRepeated in the file (skipped)',
    ])
    expect(screen.getByRole('button', { name: 'Import 1 entry' })).toBeTruthy()

    // The file input was reset once read (§5.4) and nothing secret is on the page.
    expect(input.value).toBe('')
    for (const s of [pw1, pw2, note]) expect(pageText()).not.toContain(s)
    expect(h.posts).toHaveLength(0)
    expect(h.unexpectedRequests).toEqual([])
  })

  it('detects a Firefox export', async () => {
    const h = await createImportHarness()
    const { user } = renderImport(h)
    await pick(user, firefoxExportCsv([{ url: 'https://ff.example.test', username: 'fox' }]))
    const summary = (await screen.findByText('Format')).closest('dl') as HTMLElement
    expect(summary.textContent).toContain('Firefox export')
    expect(within(screen.getByRole('table')).getByText('ff.example.test')).toBeTruthy()
  })

  it('refuses a file that is not a browser export, with the parser message and no request', async () => {
    const h = await createImportHarness()
    const { user } = renderImport(h)
    await pick(user, 'a,b,c\n1,2,3\n')
    const alert = await screen.findByText(/This file is not a Firefox or Chrome password export/)
    expect(alert.getAttribute('role')).toBe('alert')
    const input = screen.getByLabelText(FILE_LABEL)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toContain(alert.id)
    expect(h.requests.filter((r) => r.includes('/resources'))).toEqual([])
  })

  it('encrypts each entry with the vault key through the create helper — notes sealed as `notes`, never in the metadata (§3, §5.2)', async () => {
    const pw1 = syntheticImportSecret()
    const pw2 = syntheticImportSecret()
    const note = `recovery-${syntheticImportSecret()}`
    const h = await createImportHarness()
    const { user } = renderImport(h)
    await pick(
      user,
      chromeExportCsv([
        { name: 'With note', url: 'https://n.example.test', username: 'a', password: pw1, note },
        { name: 'No note', url: 'https://m.example.test', username: 'b', password: pw2 },
      ]),
    )
    await user.selectOptions(await screen.findByLabelText('Destination folder'), 'Imported')
    await user.click(screen.getByRole('button', { name: 'Import 2 entries' }))

    expect(await screen.findByRole('heading', { name: 'Import finished' })).toBeTruthy()
    expect(h.posts).toHaveLength(2)
    const byName = new Map(h.posts.map((p) => [p.body.name, p.body]))
    const withNote = byName.get('With note') as Body
    const without = byName.get('No note') as Body
    for (const body of [withNote, without]) {
      expect(body.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      )
      expect(body.type).toBe('username-password-uri')
      expect(body.description).toBeNull()
      expect(body.folderId).toBe(HARNESS_FOLDERS[0].id)
      expect(body.tagIds).toEqual([])
      expect(Object.keys(body).sort()).toEqual(
        [
          'description',
          'folderId',
          'id',
          'name',
          'secretCiphertext',
          'secretIv',
          'secretTag',
          'tagIds',
          'type',
          'uri',
          'username',
        ].sort(),
      )
      const wire = JSON.stringify(body)
      for (const s of [pw1, pw2, note]) expect(wire).not.toContain(s)
    }
    expect(await opened(h, withNote)).toEqual({ v: 1, password: pw1, notes: note })
    expect(await opened(h, without)).toEqual({ v: 1, password: pw2 })

    const report = screen
      .getByRole('heading', { name: 'Import finished' })
      .closest('section') as HTMLElement
    expect(within(report).getByText('2 entries imported. Destination: Imported.')).toBeTruthy()
    expect(within(report).getByText(IMPORT_MESSAGES.notesStored(1))).toBeTruthy()
    expect(within(report).getByText(IMPORT_MESSAGES.deleteCsvTitle)).toBeTruthy()
    expect(report.textContent).toContain(IMPORT_MESSAGES.deleteCsv)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Import finished' }))

    // Nothing in the browser's storage, nothing secret in the console (§5.1).
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    for (const s of [pw1, pw2, note]) expect(pageText()).not.toContain(s)
    expectConsoleFreeOf([pw1, pw2, note])
    expect(h.unexpectedRequests).toEqual([])
  })

  it('keeps at most 4 creates in flight and announces progress in a polite live region (§6)', async () => {
    const h = await createImportHarness({ gatePosts: true })
    const { user } = renderImport(h)
    const entries = Array.from({ length: 10 }, (_, i) => ({
      name: `Site ${i + 1}`,
      url: `https://s${i + 1}.example.test`,
      username: 'u',
    }))
    await pick(user, chromeExportCsv(entries))
    await user.click(await screen.findByRole('button', { name: 'Import 10 entries' }))

    const status = await screen.findByText('0 of 10 imported.')
    expect(status.getAttribute('role')).toBe('status')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(screen.getByLabelText(IMPORT_MESSAGES.progressLabel).tagName).toBe('PROGRESS')
    await waitFor(() => expect(h.held()).toBe(4))
    expect(h.posts).toHaveLength(4)

    await act(async () => h.release(1))
    await waitFor(() => expect(h.held()).toBe(4))
    expect(h.posts).toHaveLength(5)
    expect(await screen.findByText('1 of 10 imported.')).toBeTruthy()

    while (h.posts.length < 10 || h.held() > 0) {
      await act(async () => h.release())
      await new Promise((r) => setTimeout(r, 0))
    }
    expect(await screen.findByRole('heading', { name: 'Import finished' })).toBeTruthy()
    expect(h.peakInFlight()).toBe(4)
    expect(h.posts).toHaveLength(10)
  })

  it('skips duplicates by default, lists them in the report, and imports them when asked (§4)', async () => {
    const h = await createImportHarness({
      existing: [{ name: 'Old', uri: 'https://dup.example.test', username: 'me' }],
    })
    const { user } = renderImport(h)
    const csv = chromeExportCsv([
      { name: 'Fresh', url: 'https://fresh.example.test', username: 'me' },
      { name: 'Dup', url: 'https://dup.example.test', username: 'me' },
    ])
    await pick(user, csv)
    await user.click(await screen.findByRole('button', { name: 'Import 1 entry' }))
    await screen.findByRole('heading', { name: 'Import finished' })
    expect(h.posts.map((p) => p.body.name)).toEqual(['Fresh'])
    expect(screen.getByText('1 duplicate skipped')).toBeTruthy()
    expect(screen.getByText('Row 2: Dup (me)')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Import another file' }))
    await pick(user, csv)
    await user.click(await screen.findByLabelText(IMPORT_MESSAGES.includeDuplicates))
    expect(screen.getByText('Already in your vault (imported anyway)')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Import 2 entries' }))
    await screen.findByRole('heading', { name: 'Import finished' })
    // Creates run concurrently: compare the second run's set, not the arrival order.
    expect(
      h.posts
        .slice(1)
        .map((p) => p.body.name)
        .sort(),
    ).toEqual(['Dup', 'Fresh'])
    expect(h.posts).toHaveLength(3)
    expect(screen.queryByText(/duplicates? skipped/)).toBeNull()
  })

  it('when the vault cannot be read in full, says so and keeps the import disabled until the user accepts (§4)', async () => {
    const h = await createImportHarness({ incompleteVault: true })
    const { user } = renderImport(h)
    await pick(
      user,
      chromeExportCsv([
        { name: 'A', url: 'https://a.example.test', username: 'u' },
        { name: 'A again', url: 'https://a.example.test', username: 'u' },
      ]),
    )
    expect(await screen.findByText(IMPORT_MESSAGES.vaultIncomplete)).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Import 1 entry' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    // Duplicates inside the file are still detected.
    expect(screen.getByText('Repeated in the file (skipped)')).toBeTruthy()
    await user.click(screen.getByLabelText(IMPORT_MESSAGES.skipVaultCheck))
    expect(button.disabled).toBe(false)
    await user.click(button)
    await screen.findByRole('heading', { name: 'Import finished' })
    expect(h.posts.map((p) => p.body.name)).toEqual(['A'])
    expect(h.requests.filter((r) => r === 'GET /api/v1/resources')).toHaveLength(50)
  })

  it('reports a failed entry with its HTTP status only, keeps going, and retries it with the same id (§6)', async () => {
    const secretPw = syntheticImportSecret()
    let failFirstB = true
    const h = await createImportHarness({
      answer: (_n, body) => {
        if (body.name === 'B' && failFirstB) {
          failFirstB = false
          return 500
        }
        if (body.name === 'C') return 'network'
        return 201
      },
    })
    const { user } = renderImport(h)
    await pick(
      user,
      chromeExportCsv([
        { name: 'A', url: 'https://a.example.test', username: 'u' },
        { name: 'B', url: 'https://b.example.test', username: 'u', password: secretPw },
        { name: 'C', url: 'https://c.example.test', username: 'u' },
        { name: 'D', url: 'https://d.example.test', username: 'u' },
      ]),
    )
    await user.click(await screen.findByRole('button', { name: 'Import 4 entries' }))
    await screen.findByRole('heading', { name: 'Import finished' })
    expect(
      screen.getByText('2 entries imported. Destination: Vault root (no folder).'),
    ).toBeTruthy()
    expect(screen.getByText(IMPORT_MESSAGES.failedIntro(2))).toBeTruthy()
    expect(screen.getByText('Row 2, B: server answered 500')).toBeTruthy()
    expect(screen.getByText('Row 3, C: no answer from the server')).toBeTruthy()
    expect(pageText()).not.toContain(secretPw)

    const firstIds = new Map(h.posts.map((p) => [p.body.name, p.body.id]))
    await user.click(screen.getByRole('button', { name: 'Retry the 2 failed entries' }))
    await screen.findByRole('heading', { name: 'Import finished' })
    await waitFor(() =>
      expect(
        screen.getByText('3 entries imported. Destination: Vault root (no folder).'),
      ).toBeTruthy(),
    )
    const retried = h.posts.slice(4)
    expect(retried.map((p) => p.body.name).sort()).toEqual(['B', 'C'])
    for (const p of retried) expect(p.body.id).toBe(firstIds.get(p.body.name))
    expect(screen.getByText('Row 3, C: no answer from the server')).toBeTruthy()
    expect(screen.queryByText(/Row 2, B/)).toBeNull()
    expect(await opened(h, retried.find((p) => p.body.name === 'B')!.body)).toEqual({
      v: 1,
      password: secretPw,
    })
  })

  it('"Stop the import" starts no further entry and reports what was imported', async () => {
    const h = await createImportHarness({ gatePosts: true })
    const { user } = renderImport(h)
    await pick(
      user,
      chromeExportCsv(
        Array.from({ length: 8 }, (_, i) => ({
          name: `S${i}`,
          url: `https://s${i}.example.test`,
          username: 'u',
        })),
      ),
    )
    await user.click(await screen.findByRole('button', { name: 'Import 8 entries' }))
    await waitFor(() => expect(h.held()).toBe(4))
    await user.click(screen.getByRole('button', { name: IMPORT_MESSAGES.stop }))
    await act(async () => h.release())
    await screen.findByRole('heading', { name: 'Import stopped' })
    expect(h.posts).toHaveLength(4)
    expect(screen.getByText(/4 entries imported/)).toBeTruthy()
    expect(screen.getByText(new RegExp(IMPORT_MESSAGES.notStarted(4)))).toBeTruthy()
    expect(screen.getByText(new RegExp(IMPORT_MESSAGES.rerun.replace(/[.:]/g, '.')))).toBeTruthy()
  })

  it('leaving the screen mid-import (as a lock does) stops it; the vault then shows the counts only (§5.5)', async () => {
    const h = await createImportHarness({ gatePosts: true })
    const { user, router } = renderImport(h)
    await pick(
      user,
      chromeExportCsv(
        Array.from({ length: 9 }, (_, i) => ({
          name: `L${i}`,
          url: `https://l${i}.example.test`,
          username: 'u',
        })),
      ),
    )
    await user.click(await screen.findByRole('button', { name: 'Import 9 entries' }))
    await waitFor(() => expect(h.held()).toBe(4))
    await act(async () => {
      await router.navigate('/vault')
    })
    await act(async () => h.release())
    await waitFor(() => expect(useImportNoticeStore.getState().notice).not.toBeNull())
    expect(h.posts).toHaveLength(4)
    expect(useImportNoticeStore.getState().notice).toEqual({
      account: 'test-user@example.test',
      imported: 4,
      planned: 9,
      failed: 0,
      vaultChecked: true,
    })
    const notice = await screen.findByText(/Your last import stopped before the end/)
    expect(notice.textContent).toContain('4 of 9 entries imported.')
    expect(notice.textContent).toContain(IMPORT_MESSAGES.rerun)
    expect(screen.getByRole('link', { name: IMPORT_MESSAGES.openImport })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: IMPORT_MESSAGES.dismiss }))
    expect(screen.queryByText(/Your last import stopped/)).toBeNull()
  })

  it('a lock while the import runs stops it: no create starts after the vault key is gone', async () => {
    const h = await createImportHarness({ gatePosts: true })
    const { user } = renderImport(h)
    await pick(
      user,
      chromeExportCsv(
        Array.from({ length: 9 }, (_, i) => ({
          name: `K${i}`,
          url: `https://k${i}.example.test`,
          username: 'u',
        })),
      ),
    )
    await user.click(await screen.findByRole('button', { name: 'Import 9 entries' }))
    await waitFor(() => expect(h.held()).toBe(4))
    // The header's Lock: POST /auth/lock, then /unlock and the session cleared.
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (String(input).endsWith('/auth/lock'))
        return { ok: true, status: 200, json: async () => ({}) }
      return h.fetch(input, init)
    })
    await user.click(screen.getByRole('button', { name: 'Lock vault' }))
    await screen.findByRole('heading', { level: 1, name: 'Unlock' })
    await act(async () => h.release())
    await waitFor(() => expect(useImportNoticeStore.getState().notice).not.toBeNull())
    expect(h.posts).toHaveLength(4)
    expect(useImportNoticeStore.getState().notice).toMatchObject({ imported: 4, planned: 9 })
  })

  it('the "import stopped" notice is shown to the account that ran the import only, then dropped for another', async () => {
    act(() =>
      useImportNoticeStore.getState().record({
        account: 'test-user@example.test',
        imported: 2,
        planned: 7,
        failed: 1,
        vaultChecked: false,
      }),
    )
    const h = await createImportHarness()
    const first = renderImport(h, '/vault')
    const notice = await screen.findByText(/Your last import stopped before the end/)
    expect(notice.textContent).toContain('2 of 7 entries imported.')
    // A vault too large for the duplicate check: the re-run caveat says so (§4, §5.5).
    expect(notice.textContent).toContain(IMPORT_MESSAGES.rerunUnchecked)
    first.unmount()

    act(() =>
      useImportNoticeStore.getState().record({
        account: 'someone-else@example.test',
        imported: 2,
        planned: 7,
        failed: 0,
        vaultChecked: true,
      }),
    )
    renderImport(h, '/vault')
    await screen.findByRole('heading', { level: 1, name: 'Vault' })
    await waitFor(() => expect(useImportNoticeStore.getState().notice).toBeNull())
    expect(screen.queryByText(/Your last import stopped/)).toBeNull()
  })

  it('never renders an imported uri as a link (§5.8)', async () => {
    const h = await createImportHarness()
    const { user } = renderImport(h)
    await pick(
      user,
      chromeExportCsv([
        { name: 'Js', url: 'javascript:alert(1)', username: 'u' },
        { name: 'Data', url: 'data:text/html,hi', username: 'u' },
      ]),
    )
    const table = await screen.findByRole('table')
    expect(within(table).getByText('javascript:alert(1)').closest('a')).toBeNull()
    expect(table.querySelectorAll('a')).toHaveLength(0)
  })

  it('offers nothing to import when every row is invalid', async () => {
    const h = await createImportHarness()
    const { user } = renderImport(h)
    await pick(user, chromeExportCsv([{ name: 'X', url: 'https://x.example.test', password: '' }]))
    expect(await screen.findByText(IMPORT_MESSAGES.nothingToImport)).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Import 0 entries' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('Cancel on the preview drops the file and returns to the file step', async () => {
    const h = await createImportHarness()
    const { user } = renderImport(h)
    await pick(user, chromeExportCsv([{ name: 'X', url: 'https://x.example.test', username: 'u' }]))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('table')).toBeNull()
    expect((screen.getByLabelText(FILE_LABEL) as HTMLInputElement).value).toBe('')
  })
})

describe('test-only builders', () => {
  it('no application file imports the import test harness', () => {
    const src = join(process.cwd(), 'src')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) walk(full)
        else if (
          /\.(ts|tsx)$/.test(entry) &&
          !/\.test\.(ts|tsx)$/.test(entry) &&
          !entry.includes('testHarness')
        ) {
          if (readFileSync(full, 'utf8').includes('ImportPage.testHarness'))
            offenders.push(relative(src, full))
        }
      }
    }
    walk(src)
    expect(offenders).toEqual([])
  })
})

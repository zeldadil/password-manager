/**
 * axe-core on every state of the import screen (t_810a63ad): file step, file
 * error, preview (duplicates, invalid rows, incomplete-vault warning), the run
 * in progress, the report with failures, and the "import stopped" notice.
 * jsdom grades structure, names, roles and states; contrast and target size
 * are graded in the browsers by tests/e2e/web/a11y-axe.spec.ts.
 */

import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatViolations, runAxe } from '../a11y/axe'
import { chromeExportCsv } from '../import/browserCsvFixtures'
import { IMPORT_MESSAGES } from '../import/importMessages'
import { useImportNoticeStore } from '../stores/importNoticeStore'
import { createImportHarness, csvFile, renderImport } from './ImportPage.testHarness'

afterEach(() => {
  act(() => useImportNoticeStore.getState().dismiss())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function expectClean(required: string[] = ['label']) {
  // Grade the final DOM: the shell's folder and tag lists have loaded.
  await screen.findByRole('tree', { name: 'Folders' })
  await waitFor(() => expect(screen.queryAllByText(/^Loading/)).toEqual([]))
  const results = await runAxe()
  expect(formatViolations(results)).toBe('')
  expect(results.violations).toEqual([])
  expect(
    results.incomplete.map((r) => `${r.id}: ${r.nodes.map((n) => n.target).join(' ')}`),
  ).toEqual([])
  const graded = results.passes.map((r) => r.id)
  for (const rule of [
    'landmark-one-main',
    'page-has-heading-one',
    'aria-valid-attr-value',
    ...required,
  ]) {
    expect(graded, `${rule} was not graded`).toContain(rule)
  }
}

const CSV = chromeExportCsv([
  { name: 'Mail', url: 'https://mail.example.test', username: 'alice' },
  { name: 'Mail again', url: 'https://mail.example.test', username: 'alice' },
  { name: 'Shop', url: 'https://shop.example.test', username: 'bob' },
  { name: 'Broken', url: 'https://broken.example.test', password: '' },
])

describe('ImportPage — axe on every state', () => {
  it('file step', async () => {
    const h = await createImportHarness()
    renderImport(h)
    await screen.findByLabelText(IMPORT_MESSAGES.fileLabel)
    await expectClean()
  })

  it('file refused (error linked to the input)', async () => {
    const h = await createImportHarness()
    const { user } = renderImport(h)
    await user.upload(
      await screen.findByLabelText(IMPORT_MESSAGES.fileLabel),
      csvFile('x,y\n1,2\n'),
    )
    await screen.findByRole('alert')
    await expectClean()
  })

  it('preview with duplicates, invalid rows and the incomplete-vault warning', async () => {
    const h = await createImportHarness({ incompleteVault: true })
    const { user } = renderImport(h)
    await user.upload(await screen.findByLabelText(IMPORT_MESSAGES.fileLabel), csvFile(CSV))
    await screen.findByText(IMPORT_MESSAGES.vaultIncomplete)
    // scrollable-region-focusable needs layout: graded in the browsers (a11y-axe.spec.ts).
    await expectClean(['label', 'th-has-data-cells', 'form-field-multiple-labels'])
  })

  it('import in progress', async () => {
    const h = await createImportHarness({ gatePosts: true })
    const { user } = renderImport(h)
    await user.upload(await screen.findByLabelText(IMPORT_MESSAGES.fileLabel), csvFile(CSV))
    await user.click(await screen.findByRole('button', { name: 'Import 2 entries' }))
    await waitFor(() => expect(h.held()).toBe(2))
    await expectClean([])
    await act(async () => h.release())
    await screen.findByRole('heading', { name: 'Import finished' })
  })

  it('report with a failure, skipped duplicates and invalid rows', async () => {
    const h = await createImportHarness({ answer: (n) => (n === 0 ? 503 : 201) })
    const { user } = renderImport(h)
    await user.upload(await screen.findByLabelText(IMPORT_MESSAGES.fileLabel), csvFile(CSV))
    await user.click(await screen.findByRole('button', { name: 'Import 2 entries' }))
    await screen.findByRole('heading', { name: 'Import finished' })
    await screen.findByText(IMPORT_MESSAGES.failedIntro(1))
    await expectClean([])
  })

  it('"import stopped" notice on the vault', async () => {
    act(() =>
      useImportNoticeStore.getState().record({
        account: 'test-user@example.test',
        imported: 3,
        planned: 10,
        failed: 0,
        vaultChecked: false,
      }),
    )
    const h = await createImportHarness()
    renderImport(h, '/vault')
    await screen.findByText(/Your last import stopped/)
    await waitFor(() => expect(screen.queryAllByText(/^Loading/)).toEqual([]))
    await expectClean()
  })
})

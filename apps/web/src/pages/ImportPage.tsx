/**
 * Browser password import — ADR-014 (t_810a63ad): file → preview → confirm →
 * progress → report.
 *
 * Security rules (ADR-014 §5, SEC-001):
 * - The file is read with the File API. Its content, the parsed rows and the
 *   plaintext passwords/notes never leave this component: they live in refs
 *   (never in React state, never in the query cache, never in storage) and are
 *   never logged. The file input is reset as soon as the file is read.
 * - The preview and the report render name, username, uri, row numbers and
 *   statuses only (`previewRows`), never a password or a note (§5.3). An uri is
 *   plain text, never a link (§5.8).
 * - Each entry goes through the create helper (`createResource`, §3/§6): the
 *   password — and a Chrome note as the `notes` key — is sealed with the
 *   session's unwrapped vault key under the entry's id, and the server receives
 *   what a manual create sends. At most 4 creates are in flight (`runBounded`).
 * - A failed entry is reported with its HTTP status only; the import goes on,
 *   and "Retry" re-sends the failed entries with the same ids (§6).
 * - The run is tied to the screen and to the vault key it started with: leaving
 *   the screen, a lock, a session end or "Stop" starts no further entry (§5.5).
 *   When the screen went away, the counts go to the import notice store
 *   (numbers only) so the vault can say how many were imported.
 * - At the end, on cancel, lock or navigation, the parsed rows are dropped
 *   (§5.4); only the failed entries are kept, for "Retry", until the user
 *   leaves the report. The decoded file text itself is never kept: the parser
 *   returns independent copies of every field (`detachString`), so what the
 *   preview/report state and the render closures capture (names, usernames,
 *   uris, the failed entries) cannot pin the whole file in memory
 *   (t_2914ae3d; pinned by tests/e2e/web/import-memory.spec.ts).
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useSession } from '../auth/SessionProvider'
import { useSessionRequest } from '../auth/useSessionRequest'
import { folderPaths } from '../api/folders'
import {
  createResource,
  listAllPages,
  type ResourceDto,
  type ResourceFormValues,
} from '../api/resources'
import ImportStoppedNotice from '../components/ImportStoppedNotice'
import { useFoldersQuery } from '../hooks/useFolders'
import {
  ImportFileError,
  parseBrowserCsvFile,
  type BrowserCsvParseResult,
  type InvalidImportRow,
} from '../import/browserCsv'
import { formatLabel, IMPORT_MESSAGES } from '../import/importMessages'
import {
  buildImportPlan,
  countPlan,
  entriesToImport,
  previewRows,
  type ImportCounts,
  type ImportPlan,
  type PlannedEntry,
  type PreviewRow,
} from '../import/importPlan'
import { runBounded, type ItemOutcome } from '../import/importRunner'
import { useImportNoticeStore } from '../stores/importNoticeStore'
import './ImportPage.css'

type Step = 'pick' | 'checking' | 'check-failed' | 'preview' | 'running' | 'report'

/** What the preview shows: safe fields only (no password, no note). */
interface PreviewState {
  format: ImportPlan['format']
  dataRowCount: number
  counts: ImportCounts
  rows: PreviewRow[]
  invalid: InvalidImportRow[]
  vaultChecked: boolean
}

interface Progress {
  total: number
  settled: number
  created: number
  failed: number
}

/** A failed entry as the report shows it (metadata + HTTP status only). */
interface FailedLine {
  id: string
  rowNumber: number
  name: string
  status: number | null
}

/** What a run carries into its report besides its own outcome. */
interface RunContext {
  skipped: PreviewRow[]
  invalid: InvalidImportRow[]
  vaultChecked: boolean
  folderId: string | null
  folderLabel: string
  /** Entries and notes created by the earlier runs of this report ("Retry"). */
  priorCreated: number
  priorNotes: number
}

interface ReportState extends RunContext {
  stopped: boolean
  /** All runs of this report together. */
  created: number
  notStarted: number
  failed: FailedLine[]
  notesStored: number
}

/** Live-region granularity: announce every 10 %, not every entry. */
const ANNOUNCE_STEPS = 10

function valuesFor(entry: PlannedEntry, folderId: string | null): ResourceFormValues {
  return {
    name: entry.row.name,
    username: entry.row.username,
    uri: entry.row.uri,
    description: '',
    type: 'username-password-uri',
    folderId,
    tagIds: [],
  }
}

export default function ImportPage() {
  const { vaultKey, account } = useSession()
  const sessionRequest = useSessionRequest()
  const queryClient = useQueryClient()
  const folders = useFoldersQuery()
  const recordNotice = useImportNoticeStore((s) => s.record)
  const uid = useId()
  const ids = {
    file: `${uid}-file`,
    fileHint: `${uid}-file-hint`,
    fileError: `${uid}-file-error`,
    folder: `${uid}-folder`,
    progress: `${uid}-progress`,
    includeDuplicates: `${uid}-include-duplicates`,
    skipVaultCheck: `${uid}-skip-vault-check`,
  }

  const [step, setStep] = useState<Step>('pick')
  const [fileError, setFileError] = useState<string | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [includeDuplicates, setIncludeDuplicates] = useState(false)
  const [skipVaultCheck, setSkipVaultCheck] = useState(false)
  const [folderId, setFolderId] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress>({
    total: 0,
    settled: 0,
    created: 0,
    failed: 0,
  })
  const [announced, setAnnounced] = useState('')
  const [report, setReport] = useState<ReportState | null>(null)

  // Plaintext lives in refs only, and only as long as needed (§5.4).
  const parsedRef = useRef<BrowserCsvParseResult | null>(null)
  const planRef = useRef<ImportPlan | null>(null)
  const retryRef = useRef<PlannedEntry[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const reportHeadingRef = useRef<HTMLHeadingElement>(null)

  // The run's guards: the screen is mounted, not stopped, same vault key.
  const mountedRef = useRef(true)
  const stopRef = useRef(false)
  const keyRef = useRef(vaultKey)
  keyRef.current = vaultKey
  const requestRef = useRef(sessionRequest)
  requestRef.current = sessionRequest
  const accountRef = useRef<string | null>(account?.identifier ?? null)
  accountRef.current = account?.identifier ?? null

  const dropRows = useCallback(() => {
    parsedRef.current = null
    planRef.current = null
    retryRef.current = []
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      // Leaving the screen (navigation, lock, session end) stops the run and
      // drops every parsed row (§5.4, §5.5).
      mountedRef.current = false
      stopRef.current = true
      parsedRef.current = null
      planRef.current = null
      retryRef.current = []
    }
  }, [])

  // A lock or a new unlock while on the screen: the rows belong to the old key.
  const startKeyRef = useRef(vaultKey)
  useEffect(() => {
    if (startKeyRef.current === vaultKey) return
    startKeyRef.current = vaultKey
    stopRef.current = true
    dropRows()
    setPreview(null)
    setStep((s) => (s === 'running' || s === 'report' ? s : 'pick'))
  }, [vaultKey, dropRows])

  useEffect(() => {
    if (step === 'report') reportHeadingRef.current?.focus()
  }, [step])

  const folderOptions = useMemo(() => folderPaths(folders.data ?? []), [folders.data])
  const folderLabel = (id: string | null) =>
    id === null
      ? IMPORT_MESSAGES.folderRoot
      : (folderOptions.find((o) => o.id === id)?.label ?? IMPORT_MESSAGES.folderRoot)

  // ── Reading the file, then the vault for duplicates ──────────────────────

  const checkVault = useCallback(async () => {
    const parsed = parsedRef.current
    if (!parsed) return
    setStep('checking')
    let existing: ResourceDto[] | null
    try {
      const list = await requestRef.current((c) => listAllPages<ResourceDto>(c, '/resources'))
      existing = list.complete ? list.items : null
    } catch {
      if (mountedRef.current) setStep('check-failed')
      return
    }
    if (!mountedRef.current || parsedRef.current !== parsed) return
    const plan = buildImportPlan(parsed, existing)
    parsedRef.current = null
    planRef.current = plan
    setPreview({
      format: plan.format,
      dataRowCount: plan.dataRowCount,
      counts: countPlan(plan),
      rows: previewRows(plan),
      invalid: plan.invalid,
      vaultChecked: plan.vaultChecked,
    })
    setIncludeDuplicates(false)
    setSkipVaultCheck(false)
    setStep('preview')
  }, [])

  const handleFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const input = event.currentTarget
      const file = input.files?.[0]
      if (!file) return
      setFileError(null)
      setRunError(null)
      let parsed: BrowserCsvParseResult
      try {
        parsed = await parseBrowserCsvFile(file)
      } catch (error) {
        // ImportFileError messages name a limit or a line, never a value.
        if (mountedRef.current) {
          setFileError(
            error instanceof ImportFileError ? error.message : IMPORT_MESSAGES.readFailed,
          )
        }
        input.value = ''
        return
      }
      // The file reference is not needed any more (§5.4).
      input.value = ''
      if (!mountedRef.current) return
      parsedRef.current = parsed
      await checkVault()
    },
    [checkVault],
  )

  const cancelPreview = () => {
    dropRows()
    setPreview(null)
    setStep('pick')
    headingRef.current?.focus()
  }

  // ── Running ──────────────────────────────────────────────────────────────

  const run = useCallback(
    async (entries: PlannedEntry[], context: RunContext) => {
      const key = keyRef.current
      if (!key) {
        setRunError(IMPORT_MESSAGES.noKey)
        return
      }
      setRunError(null)
      stopRef.current = false
      // The account that runs the import: the notice is for it only.
      const runAccount = accountRef.current
      const total = entries.length
      let created = 0
      let notesStored = 0
      const failedEntries: PlannedEntry[] = []
      const failedLines: FailedLine[] = []
      let lastStep = -1
      setProgress({ total, settled: 0, created: 0, failed: 0 })
      setAnnounced(IMPORT_MESSAGES.progress(0, total, 0))
      setStep('running')

      const onSettled = (entry: PlannedEntry, outcome: ItemOutcome) => {
        if (outcome.state === 'created') {
          created += 1
          if (entry.row.notes !== '') notesStored += 1
        } else {
          failedEntries.push(entry)
          failedLines.push({
            id: entry.idRef.current,
            rowNumber: entry.row.rowNumber,
            name: entry.row.name,
            status: outcome.status,
          })
        }
        if (!mountedRef.current) return
        const settled = created + failedLines.length
        setProgress({ total, settled, created, failed: failedLines.length })
        const reached = Math.floor((settled / total) * ANNOUNCE_STEPS)
        if (reached !== lastStep) {
          lastStep = reached
          setAnnounced(IMPORT_MESSAGES.progress(created, total, failedLines.length))
        }
      }

      const result = await runBounded(
        entries,
        (entry) =>
          requestRef.current((c) =>
            createResource(
              c,
              key,
              valuesFor(entry, context.folderId),
              entry.row.password,
              entry.idRef,
              entry.row.notes !== '' ? { secretExtra: { notes: entry.row.notes } } : {},
            ),
          ),
        {
          shouldContinue: () => mountedRef.current && !stopRef.current && keyRef.current === key,
          onSettled,
        },
      )

      if (created > 0 && keyRef.current === key) {
        queryClient.invalidateQueries({ queryKey: ['resources'] }).catch(() => {})
      }

      if (!mountedRef.current || keyRef.current !== key) {
        // The screen went away (lock, session end, navigation): keep the counts
        // only, for the notice on the next screens (§5.5). The rows are gone.
        recordNotice({
          account: runAccount,
          imported: context.priorCreated + created,
          planned: context.priorCreated + total,
          failed: failedLines.length,
          vaultChecked: context.vaultChecked,
        })
        return
      }

      retryRef.current = failedEntries
      planRef.current = null
      setReport({
        ...context,
        stopped: result.stopped,
        created: context.priorCreated + created,
        notStarted: result.notStarted,
        failed: failedLines,
        notesStored: context.priorNotes + notesStored,
      })
      setStep('report')
    },
    [queryClient, recordNotice],
  )

  const startImport = () => {
    const plan = planRef.current
    if (!plan || !preview) return
    const entries = entriesToImport(plan, { includeDuplicates })
    void run(entries, {
      skipped: includeDuplicates ? [] : preview.rows.filter((r) => r.status !== 'new'),
      invalid: preview.invalid,
      vaultChecked: preview.vaultChecked,
      folderId,
      folderLabel: folderLabel(folderId),
      priorCreated: 0,
      priorNotes: 0,
    })
  }

  const retryFailed = () => {
    if (!report) return
    const entries = retryRef.current
    void run(entries, {
      skipped: report.skipped,
      invalid: report.invalid,
      vaultChecked: report.vaultChecked,
      folderId: report.folderId,
      folderLabel: report.folderLabel,
      priorCreated: report.created,
      priorNotes: report.notesStored,
    })
  }

  const startOver = () => {
    dropRows()
    setReport(null)
    setPreview(null)
    setStep('pick')
  }

  // ── Render ───────────────────────────────────────────────────────────────

  const counts = preview?.counts
  const toImport = counts ? (includeDuplicates ? counts.valid : counts.new) : 0
  const blockedByVaultCheck = preview !== null && !preview.vaultChecked && !skipVaultCheck
  const canImport = step === 'preview' && toImport > 0 && !blockedByVaultCheck && vaultKey !== null
  const duplicates = counts ? counts.duplicateVault + counts.duplicateFile : 0

  return (
    <div className="import-page">
      <h1 className="import-page__heading" ref={headingRef} tabIndex={-1}>
        Import passwords
      </h1>

      <ImportStoppedNotice />

      {step === 'pick' || step === 'checking' || step === 'check-failed' ? (
        <section className="import-page__section card" aria-labelledby={`${uid}-pick`}>
          <h2 id={`${uid}-pick`} className="import-page__title">
            1. Choose the file
          </h2>
          <p className="import-page__intro">{IMPORT_MESSAGES.intro}</p>
          {vaultKey === null ? (
            <p className="import-page__error" role="alert">
              {IMPORT_MESSAGES.noKey}
            </p>
          ) : null}
          <div className="field">
            <label className="field__label" htmlFor={ids.file}>
              {IMPORT_MESSAGES.fileLabel}
            </label>
            <input
              ref={fileInputRef}
              id={ids.file}
              className="input import-page__file"
              type="file"
              accept=".csv,text/csv"
              onChange={handleFile}
              disabled={step === 'checking' || vaultKey === null}
              aria-invalid={fileError !== null ? true : undefined}
              aria-describedby={
                fileError !== null ? `${ids.fileHint} ${ids.fileError}` : ids.fileHint
              }
            />
            <p id={ids.fileHint} className="field__hint">
              {IMPORT_MESSAGES.fileHint}
            </p>
            {fileError !== null ? (
              <p id={ids.fileError} className="field__error" role="alert">
                {fileError}
              </p>
            ) : null}
          </div>
          {step === 'checking' ? (
            <p className="import-page__status" role="status">
              {IMPORT_MESSAGES.checking}
            </p>
          ) : null}
          {step === 'check-failed' ? (
            <div className="import-page__error" role="alert">
              <p>{IMPORT_MESSAGES.checkFailed}</p>
              <div className="import-page__actions">
                <button type="button" className="btn" onClick={() => void checkVault()}>
                  Try again
                </button>
                <button type="button" className="btn btn--ghost" onClick={cancelPreview}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {step === 'preview' && preview && counts ? (
        <section className="import-page__section card" aria-labelledby={`${uid}-preview`}>
          <h2 id={`${uid}-preview`} className="import-page__title">
            2. Check and confirm
          </h2>
          <dl className="import-summary">
            <div>
              <dt>Format</dt>
              <dd>{formatLabel(preview.format)} export</dd>
            </div>
            <div>
              <dt>Entries in the file</dt>
              <dd>{preview.dataRowCount.toLocaleString('en-US')}</dd>
            </div>
            <div>
              <dt>New</dt>
              <dd>{counts.new.toLocaleString('en-US')}</dd>
            </div>
            <div>
              <dt>Duplicates</dt>
              <dd>
                {duplicates.toLocaleString('en-US')}
                {duplicates > 0
                  ? ` (${counts.duplicateVault.toLocaleString('en-US')} already in your vault, ${counts.duplicateFile.toLocaleString('en-US')} repeated in the file)`
                  : ''}
              </dd>
            </div>
            <div>
              <dt>Invalid rows</dt>
              <dd>{counts.invalid.toLocaleString('en-US')}</dd>
            </div>
          </dl>

          {counts.namesTruncated > 0 ? (
            <p className="field__hint">
              {counts.namesTruncated.toLocaleString('en-US')} names longer than 255 characters were
              shortened.
            </p>
          ) : null}

          {preview.invalid.length > 0 ? (
            <details className="import-details">
              <summary>{IMPORT_MESSAGES.invalidRows(preview.invalid.length)}</summary>
              <ul>
                {preview.invalid.map((r) => (
                  <li key={r.rowNumber}>{r.message}</li>
                ))}
              </ul>
            </details>
          ) : null}

          {!preview.vaultChecked ? (
            <div className="import-page__warning" role="alert">
              <p>{IMPORT_MESSAGES.vaultIncomplete}</p>
              <label className="check" htmlFor={ids.skipVaultCheck}>
                <input
                  id={ids.skipVaultCheck}
                  type="checkbox"
                  checked={skipVaultCheck}
                  onChange={(e) => setSkipVaultCheck(e.target.checked)}
                />
                {IMPORT_MESSAGES.skipVaultCheck}
              </label>
            </div>
          ) : null}

          {preview.rows.length > 0 ? (
            <div
              className="import-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Entries in the file"
            >
              <table className="import-table">
                <thead>
                  <tr>
                    <th scope="col">Row</th>
                    <th scope="col">Name</th>
                    <th scope="col">Username</th>
                    <th scope="col">URI</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.id} data-status={r.status}>
                      <td>{r.rowNumber}</td>
                      <td className="import-table__name">{r.name}</td>
                      <td>{r.username}</td>
                      <td className="import-table__uri">{r.uri}</td>
                      <td>{statusText(r.status, includeDuplicates)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <div className="import-page__options">
            {duplicates > 0 ? (
              <div>
                <label className="check" htmlFor={ids.includeDuplicates}>
                  <input
                    id={ids.includeDuplicates}
                    type="checkbox"
                    checked={includeDuplicates}
                    onChange={(e) => setIncludeDuplicates(e.target.checked)}
                  />
                  {IMPORT_MESSAGES.includeDuplicates}
                </label>
                <p className="field__hint">{IMPORT_MESSAGES.duplicatesNeverUpdate}</p>
              </div>
            ) : null}
            <div className="field import-page__folder">
              <label className="field__label" htmlFor={ids.folder}>
                {IMPORT_MESSAGES.folderLabel}
              </label>
              <select
                id={ids.folder}
                className="input"
                value={folderId ?? ''}
                onChange={(e) => setFolderId(e.target.value === '' ? null : e.target.value)}
              >
                <option value="">{IMPORT_MESSAGES.folderRoot}</option>
                {folderOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {toImport === 0 ? (
            <p className="import-page__status">{IMPORT_MESSAGES.nothingToImport}</p>
          ) : null}
          {runError !== null ? (
            <p className="import-page__error" role="alert">
              {runError}
            </p>
          ) : null}

          <div className="import-page__actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={startImport}
              disabled={!canImport}
            >
              {IMPORT_MESSAGES.importButton(toImport)}
            </button>
            <button type="button" className="btn btn--ghost" onClick={cancelPreview}>
              Cancel
            </button>
          </div>
        </section>
      ) : null}

      {step === 'running' ? (
        <section className="import-page__section card" aria-labelledby={`${uid}-running`}>
          <h2 id={`${uid}-running`} className="import-page__title">
            3. Importing
          </h2>
          <label className="field__label" htmlFor={ids.progress}>
            {IMPORT_MESSAGES.progressLabel}
          </label>
          <progress
            id={ids.progress}
            className="import-progress"
            max={Math.max(progress.total, 1)}
            value={progress.settled}
          />
          <p className="import-page__status" role="status" aria-live="polite">
            {announced}
          </p>
          <div className="import-page__actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                stopRef.current = true
              }}
            >
              {IMPORT_MESSAGES.stop}
            </button>
          </div>
        </section>
      ) : null}

      {step === 'report' && report ? (
        <section className="import-page__section card" aria-labelledby={`${uid}-report`}>
          <h2
            id={`${uid}-report`}
            className="import-page__title"
            ref={reportHeadingRef}
            tabIndex={-1}
          >
            {report.stopped ? IMPORT_MESSAGES.stoppedHeading : IMPORT_MESSAGES.finishedHeading}
          </h2>
          <p className="import-page__result">
            {IMPORT_MESSAGES.imported(report.created)} Destination: {report.folderLabel}.
          </p>
          {report.stopped ? (
            <p>
              {IMPORT_MESSAGES.notStarted(report.notStarted)}{' '}
              {report.vaultChecked ? IMPORT_MESSAGES.rerun : IMPORT_MESSAGES.rerunUnchecked}
            </p>
          ) : null}

          {report.failed.length > 0 ? (
            <div className="import-page__error">
              <p>{IMPORT_MESSAGES.failedIntro(report.failed.length)}</p>
              <ul className="import-list">
                {report.failed.map((f) => (
                  <li key={f.id}>
                    Row {f.rowNumber}, {f.name}: {IMPORT_MESSAGES.failureReason(f.status)}
                  </li>
                ))}
              </ul>
              <button type="button" className="btn" onClick={retryFailed}>
                {IMPORT_MESSAGES.retryFailed(report.failed.length)}
              </button>
            </div>
          ) : null}

          {report.notesStored > 0 ? <p>{IMPORT_MESSAGES.notesStored(report.notesStored)}</p> : null}
          {runError !== null ? (
            <p className="import-page__error" role="alert">
              {runError}
            </p>
          ) : null}

          {report.skipped.length > 0 ? (
            <details className="import-details">
              <summary>{IMPORT_MESSAGES.skippedDuplicates(report.skipped.length)}</summary>
              <ul>
                {report.skipped.map((r) => (
                  <li key={r.id}>
                    Row {r.rowNumber}: {r.name}
                    {r.username !== '' ? ` (${r.username})` : ''}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {report.invalid.length > 0 ? (
            <details className="import-details">
              <summary>{IMPORT_MESSAGES.invalidRows(report.invalid.length)}</summary>
              <ul>
                {report.invalid.map((r) => (
                  <li key={r.rowNumber}>{r.message}</li>
                ))}
              </ul>
            </details>
          ) : null}

          <div className="import-page__warning import-page__delete-csv">
            <p>
              <strong>{IMPORT_MESSAGES.deleteCsvTitle}</strong> {IMPORT_MESSAGES.deleteCsv}
            </p>
          </div>

          <div className="import-page__actions">
            <Link to="/vault" className="btn btn--primary">
              Go to the vault
            </Link>
            <button type="button" className="btn btn--ghost" onClick={startOver}>
              Import another file
            </button>
          </div>
        </section>
      ) : null}
    </div>
  )
}

function statusText(status: PreviewRow['status'], includeDuplicates: boolean): string {
  if (status === 'new') return 'New'
  const label = status === 'duplicate-vault' ? 'Already in your vault' : 'Repeated in the file'
  return includeDuplicates ? `${label} (imported anyway)` : `${label} (skipped)`
}

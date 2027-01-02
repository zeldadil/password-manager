import { useEffect } from 'react'
import { Link } from 'react-router'
import { useSession } from '../auth/SessionProvider'
import { IMPORT_MESSAGES } from '../import/importMessages'
import { useImportNoticeStore, visibleImportNotice } from '../stores/importNoticeStore'
import './ImportStoppedNotice.css'

/**
 * "Your last import stopped" (ADR-014 §5.5), t_810a63ad: shown on the vault
 * and the import screen after an import stopped because its screen went away
 * (lock, session end, navigation). Counts only; shown to the account that ran
 * the import, dropped when another account is signed in.
 */
export default function ImportStoppedNotice() {
  const { active, account } = useSession()
  const identifier = account?.identifier ?? null
  const stored = useImportNoticeStore((s) => s.notice)
  const dismiss = useImportNoticeStore((s) => s.dismiss)
  const notice = visibleImportNotice(stored, identifier)

  // Another account is signed in: that notice is not theirs, drop it.
  useEffect(() => {
    if (active && stored !== null && notice === null) dismiss()
  }, [active, stored, notice, dismiss])

  if (notice === null) return null
  return (
    <div className="import-notice" role="alert">
      <p>
        {IMPORT_MESSAGES.stoppedNotice(notice.imported, notice.planned)}{' '}
        {notice.vaultChecked ? IMPORT_MESSAGES.rerun : IMPORT_MESSAGES.rerunUnchecked}
      </p>
      <p>
        <strong>{IMPORT_MESSAGES.deleteCsvTitle}</strong> {IMPORT_MESSAGES.deleteCsv}
      </p>
      <div className="import-notice__actions">
        <Link to="/import" className="btn btn--sm">
          {IMPORT_MESSAGES.openImport}
        </Link>
        <button type="button" className="btn btn--sm btn--ghost" onClick={dismiss}>
          {IMPORT_MESSAGES.dismiss}
        </button>
      </div>
    </div>
  )
}

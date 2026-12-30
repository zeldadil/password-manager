import { Link } from 'react-router'
import { useResourceSaveStore } from '../stores/resourceSaveStore'

/**
 * Notices for optimistic edits that the API rejected and that were rolled back
 * (FE-003i, t_c7258993). Each is an alert with an "Edit again" link (unless
 * the resource is gone) and a Dismiss button. Plaintext metadata only: the
 * texts are fixed and name the resource, nothing else.
 */
export default function SaveNotices() {
  const notices = useResourceSaveStore((s) => s.notices)
  const dismiss = useResourceSaveStore((s) => s.dismiss)
  if (notices.length === 0) return null
  return (
    <div className="vault-save-notices">
      {notices.map((notice) => (
        <div key={notice.id} className="vault-save-notice" role="alert">
          <p>{notice.message}</p>
          <div className="vault-save-notice__actions">
            {notice.canEditAgain ? (
              <Link
                to={`/resources/${notice.resourceId}`}
                className="vault-action-link"
                aria-label={`Edit ${notice.resourceName} again`}
              >
                Edit again
              </Link>
            ) : null}
            <button
              type="button"
              className="vault-action-button"
              onClick={() => dismiss(notice.id)}
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

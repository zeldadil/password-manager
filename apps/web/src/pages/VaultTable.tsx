import { memo, useCallback, type MouseEvent } from 'react'
import { useNavigate } from 'react-router'
import { monogram } from './vaultMonogram'
import { vaultColumns } from './vaultColumns'

/**
 * The vault table (t_87e6d6ca). On a 1 000-resource vault, rendering every row
 * on each VaultPage state change cost ~40 ms per keystroke in the search box
 * and ~200 ms between a tag click and its request (t_a1ee8fa8 profile). So:
 *  - `VaultTable` is memoized: a keystroke, the "Searching…" flag or a new
 *    query key over the same placeholder rows does not reach it;
 *  - each `VaultRow` is memoized on props that stay the same object while its
 *    own data is unchanged: the row from the query cache (TanStack's
 *    structural sharing keeps unchanged rows, `overlayRow` returns the row
 *    itself when no edit is pending), and the folder / tag name lookups only
 *    when the row has a folder / tags. A refresh, an optimistic edit or the
 *    tag names arriving re-render only the rows they change;
 *  - the row links are plain `<a href>`, not router `<Link>`s: a `<Link>`
 *    reads the router location, so every URL change (a tag click) re-rendered
 *    2 000 of them under memoized rows, and each one carries hooks and an
 *    effect to mount and unmount. One click handler on the table body does
 *    what `<Link>` does: a plain left click navigates in the app, a modified
 *    click (new tab, new window…) is left to the browser;
 *  - a new list (another search term or tag) replaces the table body as a
 *    whole (`listKey`): one DOM removal instead of one per row.
 */

/**
 * One row of GET /api/v1/resources (ADR-004 Resource, list subset). The API
 * returns ids only for the folder and the tags; their names are resolved
 * against GET /folders and GET /tags (t_af3091c3).
 */
export interface ResourceRow {
  id: string
  name: string
  username: string | null
  uri: string | null
  folderId: string | null
  tagIds?: readonly string[] | null
}

/** A row as the table shows it: an optimistic edit may be pending (FE-003i). */
export type VaultTableRow = ResourceRow & { pendingSave?: boolean }

/** The name of `id`, or the label to show while it cannot be named. */
export type NameOf = (id: string, unknown: string) => { text: string; known: boolean }

/** What the Folder / Tags cells show for an id that has no name (yet). */
export const LOADING_LABEL = 'Loading…'
export const UNKNOWN_FOLDER = 'Unknown folder'
export const UNKNOWN_TAG = 'Unknown tag'

/** The resource page of a row (the app has no router basename). */
const resourceHref = (id: string) => `/resources/${id}`

/**
 * A click the app handles like a router `<Link>`: primary button, no modifier
 * key (those ask the browser for a new tab or window, or a download).
 */
function isPlainLeftClick(event: MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey
  )
}

const EMPTY_CELL = <span className="vault-empty-cell">—</span>

interface VaultRowProps {
  row: VaultTableRow
  /** Set only when the row has a folder, so a lookup change skips the others. */
  folderName: NameOf | undefined
  /** Set only when the row has tags, for the same reason. */
  tagName: NameOf | undefined
  /** The tag names are loading (false for a row without tags). */
  tagsPending: boolean
  onView: (id: string) => void
}

const VaultRow = memo(function VaultRow({
  row,
  folderName,
  tagName,
  tagsPending,
  onView,
}: VaultRowProps) {
  const folder = row.folderId && folderName ? folderName(row.folderId, UNKNOWN_FOLDER) : null
  const tagIds = tagName ? (row.tagIds ?? []) : []
  const pendingSave = row.pendingSave === true
  return (
    <tr
      className={pendingSave ? 'vault-tr vault-tr--saving' : 'vault-tr'}
      aria-busy={pendingSave ? true : undefined}
    >
      <td className="vault-td-name">
        <span className="vault-name">
          {/* Decorative monogram, drawn by CSS from data-initial
              (::before): no text node, so the row's text still
              starts with the resource name. */}
          <span className="vault-monogram" data-initial={monogram(row.name)} aria-hidden="true" />
          <a
            href={resourceHref(row.id)}
            className="vault-name-link"
            aria-label={`Open ${row.name}`}
          >
            {row.name}
          </a>
          {pendingSave ? <span className="vault-saving">Saving…</span> : null}
        </span>
      </td>
      <td className="vault-td" data-th="Username">
        {row.username || EMPTY_CELL}
      </td>
      <td className="vault-td" data-th="URI">
        {row.uri || EMPTY_CELL}
      </td>
      <td className="vault-td" data-th="Folder">
        {folder ? (
          folder.known ? (
            folder.text
          ) : (
            <span className="vault-unresolved-cell">{folder.text}</span>
          )
        ) : (
          EMPTY_CELL
        )}
      </td>
      <td className="vault-td" data-th="Tags">
        {/* While the tag names load, the cell says so once, not once per tag. */}
        {tagIds.length > 0 && tagsPending ? (
          <span className="vault-unresolved-cell">{LOADING_LABEL}</span>
        ) : tagIds.length > 0 && tagName ? (
          <ul className="vault-tags" aria-label={`Tags for ${row.name}`}>
            {tagIds.map((id, i) => {
              const tag = tagName(id, UNKNOWN_TAG)
              return (
                <li
                  key={`${id}-${i}`}
                  className={
                    tag.known ? 'badge vault-tag' : 'badge vault-tag vault-tag--unresolved'
                  }
                >
                  {tag.text}
                </li>
              )
            })}
          </ul>
        ) : (
          EMPTY_CELL
        )}
      </td>
      <td className="vault-td vault-td-actions" data-th="Actions">
        <span className="vault-actions">
          <button
            type="button"
            className="btn btn--sm vault-action-button"
            onClick={() => onView(row.id)}
            aria-label={`View ${row.name}`}
            aria-haspopup="dialog"
          >
            View
          </button>{' '}
          <a
            href={resourceHref(row.id)}
            className="btn btn--sm btn--ghost vault-action-link"
            aria-label={`Edit ${row.name}`}
          >
            Edit
          </a>
        </span>
      </td>
    </tr>
  )
})

export interface VaultTableProps {
  /**
   * Identifies the list the rows belong to (search term + tag). A new value
   * replaces the whole table body (one DOM removal); the same value updates
   * the rows in place.
   */
  listKey: string
  rows: readonly VaultTableRow[]
  folderName: NameOf
  tagName: NameOf
  tagsPending: boolean
  /** Opens the detail window of a row; must keep its identity across renders. */
  onView: (id: string) => void
}

const VaultTable = memo(function VaultTable({
  listKey,
  rows,
  folderName,
  tagName,
  tagsPending,
  onView,
}: VaultTableProps) {
  const navigate = useNavigate()
  // Navigation for every row link, in one place (see the header comment).
  const handleClick = useCallback(
    (event: MouseEvent<HTMLTableSectionElement>) => {
      if (!isPlainLeftClick(event) || !(event.target instanceof Element)) return
      const link = event.target.closest('a[href]')
      if (link === null || !event.currentTarget.contains(link)) return
      event.preventDefault()
      navigate(link.getAttribute('href') ?? '/')
    },
    [navigate],
  )
  return (
    <div className="vault-table-wrap">
      <table className="vault-table">
        <thead>
          <tr>
            {vaultColumns().map((col) => (
              <th key={col.key} scope="col" className="vault-th">
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody key={listKey} onClick={handleClick}>
          {rows.map((row) => {
            const tagged = (row.tagIds?.length ?? 0) > 0
            return (
              <VaultRow
                key={row.id}
                row={row}
                folderName={row.folderId ? folderName : undefined}
                tagName={tagged ? tagName : undefined}
                tagsPending={tagged && tagsPending}
                onView={onView}
              />
            )
          })}
        </tbody>
      </table>
    </div>
  )
})

export default VaultTable

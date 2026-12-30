import FolderTree from './FolderTree'
import PrimaryNav from './PrimaryNav'
import TagsList from './TagsList'
import type { FolderNode, TagNode } from './types'

export interface SidebarProps {
  folders?: readonly FolderNode[]
  tags?: readonly TagNode[]
  activeTagId?: string | null
  onMoveFolder?: (sourceId: string, newParentId: string | null) => void
  onFilterTag?: (tagId: string | null) => void
  /** Called when user submits a new subfolder name — parentId is the target parent (null = root). */
  onAddSubfolder?: (parentId: string | null, name: string) => void
  /** Called when user confirms a rename with a new name. */
  onRenameFolderConfirm?: (folderId: string, newName: string) => void
  /** Called when user requests deleting a folder. */
  onDeleteFolder?: (folderId: string) => void
  /** Why the last folder action failed (announced under the tree), or null. */
  folderError?: string | null
}

export default function Sidebar({
  folders = [],
  tags = [],
  activeTagId,
  onMoveFolder,
  onFilterTag,
  onAddSubfolder,
  onRenameFolderConfirm,
  onDeleteFolder,
  folderError,
}: SidebarProps) {
  return (
    <aside className="app-sidebar" aria-label="Vault navigation">
      <PrimaryNav />

      <nav className="app-sidebar__section" aria-labelledby="app-sidebar__folders-heading">
        <h2 id="app-sidebar__folders-heading" className="app-sidebar__heading">
          Folders
        </h2>
        <FolderTree
          folders={folders}
          onMove={onMoveFolder}
          onAddSubfolder={onAddSubfolder}
          onRenameConfirm={onRenameFolderConfirm}
          onDelete={onDeleteFolder}
        />
        {folderError ? (
          <p className="app-sidebar__error" role="alert">
            {folderError}
          </p>
        ) : null}
      </nav>

      <nav className="app-sidebar__section" aria-labelledby="app-sidebar__tags-heading">
        <h2 id="app-sidebar__tags-heading" className="app-sidebar__heading">
          Tags
        </h2>
        <TagsList tags={tags} activeTagId={activeTagId} onFilter={onFilterTag} />
      </nav>
    </aside>
  )
}

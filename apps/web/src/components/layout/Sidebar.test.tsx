import { render, screen, fireEvent, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import Sidebar from './Sidebar'
import type { FolderNode, TagNode } from './types'

// The sidebar carries the primary NavLinks (t_8654c4d8), which need a router.
function renderSidebar(ui: ReactElement, initialPath = '/vault') {
  return render(<MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>)
}

const folders: FolderNode[] = [
  { id: 'work', name: 'Work', parentId: null },
  { id: 'engineering', name: 'Engineering', parentId: 'work' },
]

const tags: TagNode[] = [
  { id: 't1', name: 'Production' },
  { id: 't2', name: 'Staging' },
]

describe('Sidebar', () => {
  it('renders the folder tree section with root folders', () => {
    renderSidebar(<Sidebar folders={folders} tags={tags} />)
    expect(screen.getByRole('heading', { name: 'Folders' })).toBeTruthy()
    expect(screen.getByText('Work')).toBeTruthy()
    // Engineering is hidden until Work is expanded
  })

  it('renders the tags list section', () => {
    renderSidebar(<Sidebar folders={folders} tags={tags} />)
    expect(screen.getByRole('heading', { name: 'Tags' })).toBeTruthy()
    expect(screen.getByText('Production')).toBeTruthy()
    expect(screen.getByText('Staging')).toBeTruthy()
  })

  it('is a complementary landmark', () => {
    renderSidebar(<Sidebar folders={folders} tags={tags} />)
    expect(screen.getByRole('complementary')).toBeTruthy()
  })

  it('renders expand toggle for folders with children', () => {
    renderSidebar(<Sidebar folders={folders} tags={tags} />)
    expect(screen.getByRole('button', { name: /expand work/i })).toBeTruthy()
  })

  it('passes onMoveFolder callback through to FolderTree', () => {
    const onMoveFolder = vi.fn()
    renderSidebar(<Sidebar folders={folders} tags={tags} onMoveFolder={onMoveFolder} />)

    // Expand Work first
    fireEvent.click(screen.getByRole('button', { name: /expand work/i }))
    const engRow = screen.getByText('Engineering').closest('.folder-tree__row') as HTMLElement
    const workRow = screen.getByText('Work').closest('.folder-tree__row') as HTMLElement

    const dt = { effectAllowed: 'move', setData: vi.fn() }
    fireEvent.dragStart(engRow, { dataTransfer: dt as unknown as DataTransfer })
    fireEvent.drop(workRow, { dataTransfer: dt as unknown as DataTransfer })

    expect(onMoveFolder).toHaveBeenCalledWith('engineering', 'work')
  })

  it('passes onFilterTag callback through to TagsList', () => {
    const onFilterTag = vi.fn()
    renderSidebar(<Sidebar folders={folders} tags={tags} onFilterTag={onFilterTag} />)

    fireEvent.click(screen.getByRole('button', { name: 'Production' }))
    expect(onFilterTag).toHaveBeenCalledWith('t1')
  })

  it('passes activeTagId to TagsList for controlled highlight', () => {
    renderSidebar(<Sidebar folders={folders} tags={tags} activeTagId="t1" />)
    expect(screen.getByRole('button', { name: 'Production' })).toHaveClass('tags-list__tag--active')
    expect(screen.getByRole('button', { name: 'Staging' })).not.toHaveClass(
      'tags-list__tag--active',
    )
  })

  it('renders empty folder and tag sections with headings but no lists', () => {
    renderSidebar(<Sidebar />)
    expect(screen.getByRole('heading', { name: 'Folders' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Tags' })).toBeTruthy()
    // The primary nav keeps its own list; the folder and tag sections render none.
    for (const name of ['Folders', 'Tags']) {
      expect(screen.getByRole('navigation', { name }).querySelectorAll('ul')).toHaveLength(0)
    }
  })

  it('renders the primary navigation first, before the folder and tag sections', () => {
    renderSidebar(<Sidebar folders={folders} tags={tags} />)
    const primary = screen.getByRole('navigation', { name: 'Primary' })
    const sidebar = screen.getByRole('complementary')
    expect(sidebar.querySelector('nav')).toBe(primary)
    expect(
      within(primary)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Vault', 'Folders', 'Tags', 'Generator', 'Settings'])
  })

  it('renders both folder rows with expand/collapse toggles where children exist', () => {
    renderSidebar(<Sidebar folders={folders} tags={tags} />)
    // Work has children → toggle
    expect(screen.getByRole('button', { name: /expand work/i })).toBeTruthy()
    // Engineering is child of Work, hidden until expanded
    expect(screen.queryByText('Engineering')).toBeNull()
  })
})

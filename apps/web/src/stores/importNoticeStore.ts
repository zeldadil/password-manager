import { create } from 'zustand'

/**
 * The "import stopped" notice of the browser import (ADR-014 §5.5), t_810a63ad.
 *
 * When an import stops because the import screen went away (the vault locked,
 * the session ended, or the user navigated elsewhere), the screen that would
 * show its report is gone. This store keeps the COUNTS of that run so the next
 * screens can say how many entries were imported.
 *
 * Security (SEC-001, ADR-014 §5.1): numbers only — never a row, a name, a
 * password or a note — and memory only (Zustand without persistence). Nothing
 * is kept for resuming: the rows are gone from memory.
 *
 * It deliberately survives `SessionProvider.clear()` (a lock must not erase
 * the notice the user needs after unlocking), so it is tied to the account
 * that ran the import: {@link visibleImportNotice} shows it to that account
 * only, and another account's unlock drops it.
 */

export interface ImportStoppedNotice {
  /** Identifier of the account that ran the import (null when the session had none). */
  account: string | null
  /** Entries confirmed created before the stop. */
  imported: number
  /** Entries that were to be created in this run. */
  planned: number
  /** Entries whose create failed (HTTP status known or not). */
  failed: number
  /** False when the vault had more entries than the duplicate check can read (ADR-014 §4). */
  vaultChecked: boolean
}

interface ImportNoticeState {
  notice: ImportStoppedNotice | null
  record: (notice: ImportStoppedNotice) => void
  dismiss: () => void
}

export const useImportNoticeStore = create<ImportNoticeState>((set) => ({
  notice: null,
  record: (notice) =>
    set({
      notice: {
        account: notice.account,
        imported: notice.imported,
        planned: notice.planned,
        failed: notice.failed,
        vaultChecked: notice.vaultChecked,
      },
    }),
  dismiss: () => set({ notice: null }),
}))

/** The notice when it belongs to `account`, else null. */
export function visibleImportNotice(
  notice: ImportStoppedNotice | null,
  account: string | null,
): ImportStoppedNotice | null {
  return notice !== null && notice.account === account ? notice : null
}

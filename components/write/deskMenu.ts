import type { MenuItem } from '@/system/components/Menu'
import type { DeskDraft } from '@/lib/drafts/desk'
import { ADD_TO_ACCOUNT } from '@/lib/drafts/status'

export type DeskActions = {
  /** Adds a draft that its writer wrote signed in to their account. */
  onAdd: (draft: DeskDraft) => void
  onDelete: (draft: DeskDraft) => void
}

/** What a desk row says while its draft is being added. */
export const ADDING = 'Adding to your account…'

/** What a writer can do with a draft from its desk row. */
export function deskMenu(
  draft: DeskDraft,
  { onAdd, onDelete }: DeskActions
): MenuItem[] {
  const remove: MenuItem = {
    id: 'delete',
    label: 'Delete draft',
    tone: 'danger',
    onSelect: () => onDelete(draft),
  }
  if (!draft.own) return [remove]
  return [
    { id: 'add', label: ADD_TO_ACCOUNT, onSelect: () => onAdd(draft) },
    remove,
  ]
}

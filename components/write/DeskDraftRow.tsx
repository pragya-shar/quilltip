'use client'

import { AppLink } from '@/system/components/AppLink'
import { Menu } from '@/system/components/Menu'
import { deskPlace, type DeskDraft } from '@/lib/drafts/desk'
import { editedAgo, wordsLabel } from '@/lib/drafts/when'
import { ADDING, deskMenu, type DeskActions } from './deskMenu'

/** One draft: its title, words and when; a menu to add or delete it. */
export function DeskDraftRow({
  draft,
  adding = false,
  onAdd,
  onDelete,
}: {
  draft: DeskDraft
  /** Its writer pressed Add, and the account has not answered. */
  adding?: boolean
} & DeskActions) {
  const title = draft.title.trim() || 'Untitled'
  const place = adding ? ADDING : deskPlace(draft)
  return (
    <div className="qt-write-desk__row">
      <AppLink href={draft.href} className="qt-write-desk__row-link">
        <span className="qt-write-desk__row-title">{title}</span>
        <span className="qt-write-desk__meta">
          {place ? <span className="qt-write-desk__tag">{place}</span> : null}
          {wordsLabel(draft.words)} · {editedAgo(draft.editedAt)}
        </span>
      </AppLink>
      <Menu
        label={`More for ${title}`}
        className="qt-write-desk__menu"
        items={deskMenu(draft, { onAdd, onDelete })}
      />
    </div>
  )
}

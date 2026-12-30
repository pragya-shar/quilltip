'use client'

import { AppLink } from '@/system/components/AppLink'
import { Menu } from '@/system/components/Menu'
import { deskPlace, type DeskDraft } from '@/lib/drafts/desk'
import { editedAgo, wordsLabel } from '@/lib/drafts/when'
import { ADDING, deskMenu, type DeskActions } from './deskMenu'

/** The draft last edited, large: its first line and Continue writing. */
export function DeskCurrent({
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
    <article className="qt-write-desk__current" aria-label={title}>
      <AppLink href={draft.href} className="qt-write-desk__current-link">
        <span className="qt-write-desk__meta">
          {place ? `${place} · ` : ''}
          Last edited {editedAgo(draft.editedAt)}
        </span>
        <span className="qt-write-desk__current-title">{title}</span>
        {draft.firstLine ? (
          <span className="qt-write-desk__first-line">{draft.firstLine}</span>
        ) : null}
        <span className="qt-write-desk__meta">
          {wordsLabel(draft.words)} · Continue writing
        </span>
      </AppLink>
      <Menu
        label={`More for ${title}`}
        className="qt-write-desk__menu"
        items={deskMenu(draft, { onAdd, onDelete })}
      />
    </article>
  )
}

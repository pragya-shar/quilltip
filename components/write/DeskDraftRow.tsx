'use client'

import { AppLink } from '@/system/components/AppLink'
import { Menu } from '@/system/components/Menu'
import type { DeskDraft } from '@/lib/drafts/desk'
import { editedAgo, wordsLabel } from '@/lib/drafts/when'

/** One draft: its title, words and when; a menu to delete it. */
export function DeskDraftRow({
  draft,
  onDelete,
}: {
  draft: DeskDraft
  onDelete: (draft: DeskDraft) => void
}) {
  const title = draft.title.trim() || 'Untitled'
  return (
    <div className="qt-write-desk__row">
      <AppLink href={draft.href} className="qt-write-desk__row-link">
        <span className="qt-write-desk__row-title">{title}</span>
        <span className="qt-write-desk__meta">
          {draft.offered ? (
            <span className="qt-write-desk__tag">Written signed out</span>
          ) : draft.onDevice ? (
            <span className="qt-write-desk__tag">On this device</span>
          ) : null}
          {wordsLabel(draft.words)} · {editedAgo(draft.editedAt)}
        </span>
      </AppLink>
      <Menu
        label={`More for ${title}`}
        className="qt-write-desk__menu"
        items={[
          {
            id: 'delete',
            label: 'Delete draft',
            tone: 'danger',
            onSelect: () => onDelete(draft),
          },
        ]}
      />
    </div>
  )
}

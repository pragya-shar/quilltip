'use client'

import { AppLink } from '@/system/components/AppLink'
import { Menu } from '@/system/components/Menu'
import type { DeskDraft } from '@/lib/drafts/desk'
import { editedAgo, wordsLabel } from '@/lib/drafts/when'

/** The draft last edited, large: its first line and Continue writing. */
export function DeskCurrent({
  draft,
  onDelete,
}: {
  draft: DeskDraft
  onDelete: (draft: DeskDraft) => void
}) {
  const title = draft.title.trim() || 'Untitled'
  return (
    <article className="qt-write-desk__current" aria-label={title}>
      <AppLink href={draft.href} className="qt-write-desk__current-link">
        <span className="qt-write-desk__meta">
          {draft.offered
            ? 'Written signed out · '
            : draft.onDevice
              ? 'On this device · '
              : ''}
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
        items={[
          {
            id: 'delete',
            label: 'Delete draft',
            tone: 'danger',
            onSelect: () => onDelete(draft),
          },
        ]}
      />
    </article>
  )
}

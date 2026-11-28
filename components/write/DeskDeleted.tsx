'use client'

import { Button } from '@/system/components/Button'
import type { DeskDraft } from '@/lib/drafts/desk'
import { UNDO_MS } from '@/hooks/write/useDrafts'

/** A draft just deleted: Undo for a few seconds, then it goes. */
export function DeskDeleted({
  draft,
  onUndo,
}: {
  draft: DeskDraft
  onUndo: (key: string) => void
}) {
  const title = draft.title.trim() || 'Untitled'
  return (
    <div className="qt-write-desk__deleted" role="status">
      <span className="qt-write-desk__deleted-text">“{title}” deleted.</span>
      <Button variant="quiet" onClick={() => onUndo(draft.key)}>
        Undo
      </Button>
      <span
        className="qt-write-desk__deleted-clock"
        style={{ animationDuration: `${UNDO_MS}ms` }}
        aria-hidden="true"
      />
    </div>
  )
}

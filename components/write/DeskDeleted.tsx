'use client'

import { Button } from '@/system/components/Button'
import type { DeskDraft } from '@/lib/drafts/desk'
import type { DeletePhase } from '@/lib/drafts/deleteQueue'
import { UNDO_MS } from '@/hooks/write/useDrafts'

/** A draft just deleted: Undo for a few seconds; once it is going, Undo is
 * no longer offered. */
export function DeskDeleted({
  draft,
  phase,
  onUndo,
}: {
  draft: DeskDraft
  phase: DeletePhase
  onUndo: (key: string) => void
}) {
  const title = draft.title.trim() || 'Untitled'
  if (phase === 'going')
    return (
      <div className="qt-write-desk__deleted" role="status">
        <span className="qt-write-desk__deleted-text">Deleting “{title}”…</span>
      </div>
    )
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

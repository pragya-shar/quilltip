import type { DeskDraft } from '@/lib/drafts/desk'
import { editedAgo, wordsLabel } from '@/lib/drafts/when'

/** A draft named in the desk's list to choose from: enough to tell two with
 * one title apart. */
export function DeskDraftName({ draft }: { draft: DeskDraft }) {
  return (
    <span className="qt-write-desk__choice">
      <span className="qt-write-desk__row-title">
        {draft.title.trim() || 'Untitled'}
      </span>{' '}
      <span className="qt-write-desk__meta">
        {wordsLabel(draft.words)} · {editedAgo(draft.editedAt)}
      </span>
    </span>
  )
}

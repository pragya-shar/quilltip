import type { Node as DocNode } from '@tiptap/pm/model'
import { Selection } from '@tiptap/pm/state'
import type { DraftCaret } from '@/lib/drafts/record'

/** The caret's place in `doc`, measured at the record's revision `rev`. */
export function caretOf(doc: DocNode, head: number, rev: number): DraftCaret {
  const at = Math.max(0, Math.min(head, doc.content.size))
  return {
    rev,
    pos: at,
    block: doc.childCount ? doc.resolve(at).index(0) : 0,
    size: doc.content.size,
  }
}

/**
 * Where the caret goes back when the draft opens: its own place when the
 * document is the one it was measured in; otherwise (the words changed
 * elsewhere meanwhile) the end of the nearest block that is still there,
 * by its order in the document. Null for an empty document.
 */
export function placeCaret(
  doc: DocNode,
  caret: DraftCaret,
  rev: number
): Selection | null {
  if (doc.childCount === 0) return null
  if (
    caret.rev === rev &&
    caret.size === doc.content.size &&
    caret.pos <= doc.content.size
  )
    return Selection.near(doc.resolve(caret.pos))
  const index = Math.min(caret.block, doc.childCount - 1)
  let after = 0
  for (let i = 0; i <= index; i++) after += doc.child(i).nodeSize
  return Selection.near(doc.resolve(after - 1), -1)
}

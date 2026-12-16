'use client'

import { useEffect, useRef } from 'react'
import type { Editor } from '@tiptap/core'
import type { DraftSession } from '@/lib/drafts/session'
import { caretOf, placeCaret } from '@/lib/editor/caretPlace'

/**
 * Keeps where the caret is in the device record, and puts it back once
 * when the draft opens. The page never scrolls for it: the caret is set
 * where it was, and the page stays where the writer is. On a screen with
 * a fine pointer the text takes focus there (a phone's keyboard opens only
 * on the writer's own tap).
 */
export function useCaretPlace(
  editor: Editor | null,
  session: DraftSession | null,
  { loaded, restore }: { loaded: boolean; restore: boolean }
) {
  const placed = useRef<DraftSession | null>(null)

  useEffect(() => {
    if (!editor || !session || !loaded || placed.current === session) return
    placed.current = session
    const caret = session.record.caret
    if (!restore || !caret || !editor.isEditable) return
    const { state, view } = editor
    const selection = placeCaret(state.doc, caret, session.record.rev)
    if (!selection) return
    view.dispatch(
      state.tr.setSelection(selection).setMeta('addToHistory', false)
    )
    const active = document.activeElement
    const free =
      !active || active === document.body || active.matches('main, #content')
    if (free && window.matchMedia('(pointer: fine)').matches)
      (view.dom as HTMLElement).focus({ preventScroll: true })
  }, [editor, session, loaded, restore])

  useEffect(() => {
    if (!editor || !session) return
    // After the change the same keystroke made has reached the session, so
    // the place is measured at the revision that holds these words.
    const keep = () =>
      queueMicrotask(() => {
        if (placed.current !== session || editor.isDestroyed) return
        const { state } = editor
        session.setCaret(
          caretOf(state.doc, state.selection.head, session.record.rev)
        )
      })
    editor.on('selectionUpdate', keep)
    return () => {
      editor.off('selectionUpdate', keep)
    }
  }, [editor, session])
}

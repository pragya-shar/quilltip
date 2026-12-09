'use client'

import { memo, useEffect, useRef, useState } from 'react'
import { EditorContent, useEditor, type UseEditorOptions } from '@tiptap/react'
import type { Editor, JSONContent } from '@tiptap/core'
import { pictureFile } from '@/lib/editor/pictureFile'
import { editableDoc, storedDoc } from '@/lib/editor/storedDoc'
import { writingExtensions } from '@/lib/editor/writingExtensions'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'
import { showToast } from '@/system/toast'
import type { EditorView } from '@tiptap/pm/view'
import { clearBandScroll } from './viewportFit'

/** Said when an edit would nest text deeper than the account stores. */
export const TOO_DEEP =
  'That would nest the text too deeply to save to your account. Take it out of a list or quote first.'

let saidAt = 0
/** Once in a while, not on every key. */
function sayTooDeep() {
  const now = Date.now()
  if (now - saidAt < 4_000) return
  saidAt = now
  showToast({ title: TOO_DEEP, tone: 'info' })
}

/**
 * Scrolls the page so the caret is between the editor's bars as they are
 * drawn, inside the visible part of the page. Returns false (the editor's
 * own scroll) where the bars or the visual viewport cannot be read.
 */
function revealCaret(view: EditorView): boolean {
  const root = view.dom.closest('.qt-write')
  if (!root) return false
  let caret: { top: number; bottom: number }
  try {
    caret = view.coordsAtPos(view.state.selection.head)
  } catch {
    return false
  }
  const by = clearBandScroll(root, caret)
  if (by === null) return false
  if (by !== 0) window.scrollBy({ top: by, behavior: 'instant' })
  return true
}

type Props = {
  initial: JSONContent
  editable: boolean
  onChange: (doc: JSONContent) => void
  /** The editor's parse of `initial`, once, for the opening check. */
  onParsed: (doc: JSONContent) => void
  onReady: (editor: Editor | null) => void
  onLink: () => void
  onImageFile: (file: File) => void
  /** Upload pressed where a pasted picture was not added. */
  onUploadPicture: (pos: number, id: string) => void
}

/**
 * The body, in the reading face (the first line is not set in small caps
 * while writing: no lead-in). Its schema is the reader's allowlist. A
 * dropped picture file, or a pasted one when the clipboard holds no text,
 * is uploaded, never stored as data; a paste with text is pasted as text.
 *
 * The editor is built once: `initial` is read on mount only (a new draft
 * mounts a new surface), and the handlers are read when they run, so a
 * keystroke never re-renders the surface or resets the editor's options,
 * and a shortcut always calls the screen's current handler.
 */
export const WritingSurface = memo(
  function WritingSurface({
    initial,
    editable,
    onChange,
    onParsed,
    onReady,
    onLink,
    onImageFile,
    onUploadPicture,
  }: Props) {
    const handlers = useRef({
      onChange,
      onParsed,
      onLink,
      onImageFile,
      onUploadPicture,
    })
    useEffect(() => {
      handlers.current = {
        onChange,
        onParsed,
        onLink,
        onImageFile,
        onUploadPicture,
      }
    })
    const [options] = useState<UseEditorOptions>(() => ({
      immediatelyRender: false,
      shouldRerenderOnTransaction: false,
      extensions: writingExtensions({
        sources: deploymentSources(),
        onLink: () => handlers.current.onLink(),
        onTooDeep: sayTooDeep,
        onUploadPicture: (pos, id) => handlers.current.onUploadPicture(pos, id),
      }),
      content: editableDoc(initial),
      editable,
      editorProps: {
        // The system's reading typography, on the editable element itself so
        // its paragraphs are the prose's own children.
        attributes: {
          class: 'qt-prose qt-write__body',
          'data-variant': 'read',
          'aria-label': 'Article',
          role: 'textbox',
          'aria-multiline': 'true',
          spellcheck: 'true',
        },
        handlePaste: (_view, event) => {
          const file = pictureFile(event.clipboardData, 'paste')
          if (!file) return false
          event.preventDefault()
          handlers.current.onImageFile(file)
          return true
        },
        // The caret is kept clear of the top bar and the toolbar, which
        // sit over the page (and over the keyboard's edge while it is up).
        handleScrollToSelection: (view) => revealCaret(view),
        handleDrop: (_view, event) => {
          const file = pictureFile(event.dataTransfer, 'drop')
          if (!file) return false
          event.preventDefault()
          handlers.current.onImageFile(file)
          return true
        },
      },
      onCreate: ({ editor: created }) =>
        handlers.current.onParsed(storedDoc(created.getJSON())),
      onUpdate: ({ editor: current }) =>
        handlers.current.onChange(storedDoc(current.getJSON())),
    }))
    const editor = useEditor({ ...options, editable })

    useEffect(() => {
      onReady(editor)
      return () => onReady(null)
    }, [editor, onReady])

    useEffect(() => {
      if (editor && editor.isEditable !== editable) editor.setEditable(editable)
    }, [editor, editable])

    return <EditorContent editor={editor} className="qt-write__editor" />
  },
  // `initial` is read on mount only; every other prop is compared.
  (before, after) =>
    before.editable === after.editable &&
    before.onReady === after.onReady &&
    before.onChange === after.onChange &&
    before.onParsed === after.onParsed &&
    before.onLink === after.onLink &&
    before.onImageFile === after.onImageFile &&
    before.onUploadPicture === after.onUploadPicture
)

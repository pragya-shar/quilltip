'use client'

import { useEffect } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import type { Editor, JSONContent } from '@tiptap/core'
import { pictureFile } from '@/lib/editor/pictureFile'
import { storedDoc } from '@/lib/editor/storedDoc'
import { writingExtensions } from '@/lib/editor/writingExtensions'
import { deploymentSources } from '@/lib/tiptap/sanitizeReadingDoc'

/**
 * The body, in the reading face (the first line is not set in small caps
 * while writing: no lead-in). Its schema is the reader's allowlist. A
 * dropped picture file, or a pasted one when the clipboard holds no text,
 * is uploaded, never stored as data; a paste with text is pasted as text.
 */
export function WritingSurface({
  initial,
  editable,
  onChange,
  onParsed,
  onReady,
  onLink,
  onImageFile,
}: {
  initial: JSONContent
  editable: boolean
  onChange: (doc: JSONContent) => void
  /** The editor's parse of `initial`, once, for the opening check. */
  onParsed: (doc: JSONContent) => void
  onReady: (editor: Editor | null) => void
  onLink: () => void
  onImageFile: (file: File) => void
}) {
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: writingExtensions({
      sources: deploymentSources(),
      onLink,
    }),
    content: initial,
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
        onImageFile(file)
        return true
      },
      handleDrop: (_view, event) => {
        const file = pictureFile(event.dataTransfer, 'drop')
        if (!file) return false
        event.preventDefault()
        onImageFile(file)
        return true
      },
    },
    onCreate: ({ editor: created }) => onParsed(storedDoc(created.getJSON())),
    onUpdate: ({ editor: current }) => onChange(storedDoc(current.getJSON())),
  })

  useEffect(() => {
    onReady(editor)
    return () => onReady(null)
  }, [editor, onReady])

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable)
  }, [editor, editable])

  return <EditorContent editor={editor} className="qt-write__editor" />
}

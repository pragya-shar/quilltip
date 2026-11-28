'use client'

import type { Editor } from '@tiptap/core'
import { useEditorState } from '@tiptap/react'
import { Menu, type MenuItem } from '@/system/components/Menu'
import { TextStyleIcon } from '../writeIcons'
import { ToolButton } from './ToolButton'

/**
 * Text style: with text selected, Bold, Italic and (on a link) Remove link,
 * the same commands as the shortcuts; then paragraph, two heading sizes,
 * quote and the two lists. While the draft cannot be edited here (held or
 * published) the button is there but does nothing, and says why.
 */
export function TextStyleMenu({
  editor,
  disabled,
}: {
  editor: Editor | null
  disabled?: boolean
}) {
  const selection = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current
        ? {
            text: !current.state.selection.empty,
            bold: current.isActive('bold'),
            italic: current.isActive('italic'),
            link: current.isActive('link'),
          }
        : null,
  })

  if (disabled || !editor)
    return (
      <ToolButton
        icon={TextStyleIcon}
        label={
          disabled
            ? 'Text style. This draft cannot be edited here.'
            : 'Text style'
        }
        disabled
        onClick={() => {}}
      />
    )

  const run = (apply: (chain: ReturnType<Editor['chain']>) => void) => () =>
    apply(editor.chain().focus())

  const marks: MenuItem[] = selection?.text
    ? [
        {
          id: 'bold',
          label: selection.bold ? 'Not bold' : 'Bold',
          onSelect: run((c) => c.toggleBold().run()),
        },
        {
          id: 'italic',
          label: selection.italic ? 'Not italic' : 'Italic',
          onSelect: run((c) => c.toggleItalic().run()),
        },
        ...(selection.link
          ? [
              {
                id: 'unlink',
                label: 'Remove link',
                onSelect: run((c) =>
                  c.extendMarkRange('link').unsetLink().run()
                ),
              },
            ]
          : []),
      ]
    : []

  return (
    <Menu
      label="Text style"
      icon={TextStyleIcon}
      className="qt-write__tool"
      items={[
        ...marks,
        {
          id: 'paragraph',
          label: 'Paragraph',
          onSelect: run((c) => c.setParagraph().run()),
        },
        {
          id: 'heading',
          label: 'Heading',
          onSelect: run((c) => c.toggleHeading({ level: 2 }).run()),
        },
        {
          id: 'subheading',
          label: 'Subheading',
          onSelect: run((c) => c.toggleHeading({ level: 3 }).run()),
        },
        {
          id: 'quote',
          label: 'Quote',
          onSelect: run((c) => c.toggleBlockquote().run()),
        },
        {
          id: 'list',
          label: 'List',
          onSelect: run((c) => c.toggleBulletList().run()),
        },
        {
          id: 'numbered',
          label: 'Numbered list',
          onSelect: run((c) => c.toggleOrderedList().run()),
        },
      ]}
    />
  )
}

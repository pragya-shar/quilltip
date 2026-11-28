'use client'

import type { Editor } from '@tiptap/core'
import { Menu } from '@/system/components/Menu'
import { TextStyleIcon } from '../writeIcons'

/** Text style: paragraph, two heading sizes, quote and the two lists. */
export function TextStyleMenu({
  editor,
  disabled,
}: {
  editor: Editor | null
  disabled?: boolean
}) {
  const run = (apply: (chain: ReturnType<Editor['chain']>) => void) => () => {
    if (!editor || disabled) return
    const chain = editor.chain().focus()
    apply(chain)
  }
  return (
    <Menu
      label="Text style"
      icon={TextStyleIcon}
      className="qt-write__tool"
      items={[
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

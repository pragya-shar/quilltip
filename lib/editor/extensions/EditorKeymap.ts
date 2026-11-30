import { Extension } from '@tiptap/core'

type Options = {
  /** Opens the Add a link sheet (Mod-K). */
  onLink: (() => void) | null
}

/** Undo, redo, bold, italic and Add a link, on every platform. */
export const EditorKeymap = Extension.create<Options>({
  name: 'editorKeymap',
  priority: 10_000,

  addOptions() {
    return { onLink: null }
  },

  addKeyboardShortcuts() {
    const focus = () => this.editor.chain().focus()
    return {
      'Mod-z': () => focus().undo().run(),
      'Shift-Mod-z': () => focus().redo().run(),
      // The usual redo on Windows and Linux.
      'Mod-y': () => focus().redo().run(),
      'Mod-b': () => focus().toggleBold().run(),
      'Mod-i': () => focus().toggleItalic().run(),
      'Mod-k': () => {
        if (!this.options.onLink) return false
        this.options.onLink()
        return true
      },
    }
  },
})

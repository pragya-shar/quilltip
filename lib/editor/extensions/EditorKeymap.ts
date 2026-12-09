import { Extension, type Editor } from '@tiptap/core'
import { Selection, TextSelection } from '@tiptap/pm/state'

type Options = {
  /** Opens the Add a link sheet (Mod-K). */
  onLink: (() => void) | null
}

/**
 * Takes the page's selection into the editor if the editor has not read it
 * yet. The editor reads a new selection on the page's selectionchange, a
 * task a browser runs after any input waiting: on a busy page a key pressed
 * just after a selection is handled first, and would act on the caret the
 * editor read last (a link typed in as text, a mark on nothing).
 *
 * A caret at the very start of the text is not taken: a browser puts the
 * caret there when focus comes back (a Tab into the text), and the editor
 * then puts its own selection back. ProseMirror's view has the same guard.
 */
export function readPageSelection(editor: Editor): void {
  const { view } = editor
  if (view.composing || !(view.state.selection instanceof TextSelection)) return
  const page = view.dom.ownerDocument.getSelection()
  if (!page?.anchorNode || !page.focusNode) return
  if (!view.dom.contains(page.anchorNode) || !view.dom.contains(page.focusNode))
    return
  let anchor: number
  let head: number
  try {
    anchor = view.posAtDOM(page.anchorNode, page.anchorOffset, 1)
    head = view.posAtDOM(page.focusNode, page.focusOffset, 1)
  } catch {
    return
  }
  const { selection, doc } = view.state
  if (anchor < 0 || head < 0) return
  if (anchor === head && head === Selection.near(doc.resolve(0), 1).from) return
  if (selection.anchor === anchor && selection.head === head) return
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.between(doc.resolve(anchor), doc.resolve(head))
    )
  )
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
    // Bold, italic and Add a link act on the selection the writer sees.
    const selected = () => {
      readPageSelection(this.editor)
      return focus()
    }
    return {
      'Mod-z': () => focus().undo().run(),
      'Shift-Mod-z': () => focus().redo().run(),
      // The usual redo on Windows and Linux.
      'Mod-y': () => focus().redo().run(),
      'Mod-b': () => selected().toggleBold().run(),
      'Mod-i': () => selected().toggleItalic().run(),
      'Mod-k': () => {
        if (!this.options.onLink) return false
        readPageSelection(this.editor)
        this.options.onLink()
        return true
      },
    }
  },
})

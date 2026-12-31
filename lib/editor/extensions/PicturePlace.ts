import { Extension, type Editor } from '@tiptap/core'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { GapCursor } from '@tiptap/pm/gapcursor'
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { caretNear } from '@/lib/editor/caretPlace'

/**
 * Where a picture being added will go. The place is marked where the caret
 * was when the picture was chosen and moves with the text as the writer
 * keeps typing; it is a decoration, never part of the document, so a save
 * during the upload stores nothing of it. When the text around it is
 * deleted, the place goes too.
 */
export const picturePlaceKey = new PluginKey<DecorationSet>('picturePlace')

type Meta = { add: { id: string; pos: number } } | { remove: { id: string } }

const WHOLE_WORDS = new Set([
  'insertText',
  'insertReplacementText',
  'insertFromDictation',
])

function marker(): HTMLElement {
  const el = document.createElement('span')
  el.className = 'qt-write__picture-place'
  el.setAttribute('aria-hidden', 'true')
  return el
}

export const PicturePlace = Extension.create({
  name: 'picturePlace',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: picturePlaceKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            let next = set.map(tr.mapping, tr.doc)
            const meta = tr.getMeta(picturePlaceKey) as Meta | undefined
            if (meta && 'add' in meta) {
              const pos = Math.min(
                Math.max(meta.add.pos, 0),
                tr.doc.content.size
              )
              next = next.add(tr.doc, [
                Decoration.widget(pos, marker, {
                  id: meta.add.id,
                  side: -1,
                }),
              ])
            } else if (meta && 'remove' in meta) {
              next = next.remove(
                next.find(
                  undefined,
                  undefined,
                  (spec) => spec.id === meta.remove.id
                )
              )
            }
            return next
          },
        },
        // A paste that ends with a picture selects it, or the picture below,
        // and the next letter would replace that one: the caret goes to the
        // end of what was pasted.
        appendTransaction(transactions, _old, { doc, selection, tr }) {
          if (!(selection instanceof NodeSelection)) return null
          let end: number | null = null
          for (const one of transactions) {
            if (one.getMeta('uiEvent') === 'paste')
              one.mapping.maps.at(-1)?.forEach((_from, _to, _start, stop) => {
                end = stop
              })
            else if (end !== null) end = one.mapping.map(end)
          }
          return end === null
            ? null
            : tr.setSelection(caretNear(doc.resolve(end)))
        },
        props: {
          decorations: (state) => picturePlaceKey.getState(state),
          handleDOMEvents: {
            // A word that comes whole, with no key: the phone's keyboard
            // suggests it, or it is dictated. Under a picture there is no
            // line yet to write it in, and WebKit drops it: it begins one,
            // as a letter does.
            beforeinput: (view, event) => {
              if (
                !(view.state.selection instanceof GapCursor) ||
                !WHOLE_WORDS.has(event.inputType)
              )
                return false
              const text =
                event.data ?? event.dataTransfer?.getData('text/plain')
              if (!text) return false
              event.preventDefault()
              view.dispatch(view.state.tr.insertText(text).scrollIntoView())
              return true
            },
          },
        },
      }),
    ]
  },
})

/** Marks the place for a picture; returns the transaction to dispatch. */
export function markPicturePlace(
  state: EditorState,
  id: string,
  pos: number
): Transaction {
  return state.tr.setMeta(picturePlaceKey, { add: { id, pos } } satisfies Meta)
}

/** Removes the mark; returns the transaction to dispatch. */
export function clearPicturePlace(state: EditorState, id: string): Transaction {
  return state.tr.setMeta(picturePlaceKey, { remove: { id } } satisfies Meta)
}

/** Where the picture goes now, or null when its place was deleted. */
export function picturePlace(state: EditorState, id: string): number | null {
  const set = picturePlaceKey.getState(state)
  const found = set?.find(undefined, undefined, (spec) => spec.id === id)[0]
  return found ? found.from : null
}

/**
 * Puts the picture in its place now, after the writer's typing; where the
 * caret is when the text around that place was deleted. The selection stays
 * the writer's own. Only where the picture takes the empty line the caret was
 * on, and no words follow, the caret goes under the picture: the editor would
 * select a picture there, and the next letter would replace it. Returns
 * whether it was placed.
 */
export function landPicture(
  editor: Editor,
  id: string,
  attrs: Record<string, unknown>
): boolean {
  const { selection } = editor.state
  return editor
    .chain()
    .insertContentAt(
      picturePlace(editor.state, id) ?? selection.from,
      { type: 'resizableImage', attrs },
      { updateSelection: false }
    )
    .command(({ tr }) => {
      if (
        !(selection instanceof NodeSelection) &&
        tr.selection instanceof NodeSelection
      )
        tr.setSelection(
          caretNear(tr.doc.resolve(tr.mapping.map(selection.head)))
        )
      return true
    })
    .run()
}

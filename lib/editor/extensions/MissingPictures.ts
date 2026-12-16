import { Extension } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  safeImageSrc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'

/**
 * A pasted picture the reader would refuse (from another site, or a data
 * address) is never dropped without a word: where it would have been, the
 * editor says "This image was not added. Upload it from your device.",
 * with Upload. The line is a decoration, never part of the document, so it
 * is not saved or published; it goes when Upload is pressed, or with the
 * text around it.
 */
export const MISSING_PICTURE =
  'This image was not added. Upload it from your device.'

export const missingPicturesKey = new PluginKey<DecorationSet>(
  'missingPictures'
)

/** Stands where a refused picture was, only between the paste and the
 * transaction that follows it. A private-use character a writer does not
 * type. */
const SPOT = ''

type Meta = { add: number[] } | { remove: string }

type Options = {
  sources: ReadingSources
  /** Upload pressed at a line: the place it stood, and its id. */
  onUpload: ((pos: number, id: string) => void) | null
}

let nextId = 0

/** The pasted HTML with each refused picture replaced by a spot. */
export function markRefusedPictures(
  html: string,
  sources: ReadingSources
): string {
  if (!/<img/i.test(html)) return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  let changed = false
  for (const img of Array.from(doc.body.querySelectorAll('img'))) {
    if (safeImageSrc(img.getAttribute('src'), sources)) continue
    const figure = img.closest('figure')
    const block = figure ?? img
    const inText =
      !figure && !!img.parentElement?.closest('p, li, h1, h2, h3, h4, h5, h6')
    const spot = doc.createElement(inText ? 'span' : 'p')
    spot.textContent = SPOT
    block.replaceWith(spot)
    changed = true
  }
  return changed ? doc.body.innerHTML : html
}

function line(id: string, onUpload: Options['onUpload']) {
  return (_view: unknown, getPos: () => number | undefined) => {
    const el = document.createElement('span')
    el.className = 'qt-write__missing-picture'
    el.contentEditable = 'false'
    el.dataset.missingPicture = id
    el.setAttribute('role', 'note')
    const words = document.createElement('span')
    words.textContent = MISSING_PICTURE
    el.append(words)
    if (onUpload) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'qt-write__missing-picture-upload'
      button.textContent = 'Upload'
      button.addEventListener('mousedown', (event) => event.preventDefault())
      button.addEventListener('click', () => onUpload(getPos() ?? 0, id))
      el.append(button)
    }
    return el
  }
}

export const MissingPictures = Extension.create<Options>({
  name: 'missingPictures',

  addOptions() {
    return { sources: { storageOrigin: null }, onUpload: null }
  },

  addProseMirrorPlugins() {
    const { sources, onUpload } = this.options
    const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
      key: missingPicturesKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, set) {
          let next = set.map(tr.mapping, tr.doc)
          const meta = tr.getMeta(missingPicturesKey) as Meta | undefined
          if (meta && 'add' in meta) {
            next = next.add(
              tr.doc,
              meta.add.map((at) => {
                const id = `missing-${++nextId}`
                return Decoration.widget(at, line(id, onUpload), {
                  id,
                  side: -1,
                  ignoreSelection: true,
                })
              })
            )
          } else if (meta && 'remove' in meta) {
            next = next.remove(
              next.find(undefined, undefined, (spec) => spec.id === meta.remove)
            )
          }
          return next
        },
      },
      props: {
        decorations: (state) => missingPicturesKey.getState(state),
        transformPastedHTML: (html) => markRefusedPictures(html, sources),
      },
      appendTransaction(transactions, _old, state) {
        if (!transactions.some((tr) => tr.docChanged)) return null
        const spots: { from: number; to: number }[] = []
        state.doc.descendants((node, pos) => {
          if (!node.isText || !node.text?.includes(SPOT)) return
          for (
            let i = node.text.indexOf(SPOT);
            i >= 0;
            i = node.text.indexOf(SPOT, i + 1)
          )
            spots.push({ from: pos + i, to: pos + i + 1 })
        })
        if (spots.length === 0) return null
        let tr: Transaction = state.tr
        const places: number[] = []
        for (const spot of spots.reverse()) {
          const $from = tr.doc.resolve(spot.from)
          const block = $from.parent
          // A spot alone in its paragraph takes the paragraph with it.
          if (
            block.textContent === SPOT &&
            $from.depth > 0 &&
            $from.node($from.depth - 1).childCount > 1
          ) {
            const start = $from.before()
            tr = tr.delete(start, start + block.nodeSize)
            places.push(tr.mapping.map(start, -1))
          } else {
            tr = tr.delete(spot.from, spot.to)
            places.push(tr.mapping.map(spot.from, -1))
          }
        }
        // Each place was taken after its own deletion; the deletions after
        // it (earlier in the document) move it.
        const mapped = places.map((at, i) =>
          tr.mapping.slice(i + 1).map(at, -1)
        )
        return tr.setMeta(missingPicturesKey, { add: mapped } satisfies Meta)
      },
    })
    return [plugin]
  },
})

/** Removes one line; returns the transaction to dispatch. */
export function clearMissingPicture(tr: Transaction, id: string): Transaction {
  return tr.setMeta(missingPicturesKey, { remove: id } satisfies Meta)
}

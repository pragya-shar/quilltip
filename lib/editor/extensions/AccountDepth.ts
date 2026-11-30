import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { AddMarkStep, RemoveMarkStep } from '@tiptap/pm/transform'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { MAX_CONTENT_VALUE_DEPTH } from '@/convex/lib/write/document'

/**
 * The account stores a document nested at most `MAX_CONTENT_VALUE_DEPTH`
 * values deep (an object or an array is one level): the doc is 1, each
 * node level adds two (the node and its content), and text adds its marks
 * (the list, the mark, and a link's attributes). So linked text may sit 6
 * node levels deep, plain text 8.
 *
 * This guard refuses an edit that would nest anything deeper (wrapping or
 * indenting a list, a paste, a link), and calls `onTooDeep` so the editor
 * can say why. Loading or replacing a document is never refused. Only the
 * part an edit changed is measured.
 */
type Options = { onTooDeep: (() => void) | null }

const key = new PluginKey('accountDepth')

/** The deepest value the account would store for the nodes between
 * `from` and `to` of `doc`. */
export function accountDepthBetween(
  doc: PMNode,
  from: number,
  to: number
): number {
  let deepest = 2
  doc.nodesBetween(from, to, (node, pos) => {
    const level = doc.resolve(pos).depth + 2
    let depth = 2 * level - 1
    if (node.childCount > 0 || Object.keys(node.attrs).length > 0)
      depth = 2 * level
    if (node.marks.length > 0) {
      depth = Math.max(depth, 2 * level + 1)
      if (node.marks.some((mark) => Object.keys(mark.attrs).length > 0))
        depth = Math.max(depth, 2 * level + 2)
    }
    if (depth > deepest) deepest = depth
  })
  return deepest
}

/** The part of the new document a transaction changed, or null. */
function changedRange(tr: Transaction): { from: number; to: number } | null {
  let from = Infinity
  let to = -Infinity
  tr.steps.forEach((step, index) => {
    const later = tr.mapping.slice(index + 1)
    const note = (start: number, end: number) => {
      from = Math.min(from, later.map(start, -1))
      to = Math.max(to, later.map(end, 1))
    }
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      note(step.from, step.to)
      return
    }
    step
      .getMap()
      .forEach((_oldStart, _oldEnd, newStart, newEnd) => note(newStart, newEnd))
  })
  if (from === Infinity) return null
  const size = tr.doc.content.size
  return { from: Math.max(0, from), to: Math.min(size, Math.max(to, from)) }
}

export const AccountDepth = Extension.create<Options>({
  name: 'accountDepth',

  addOptions() {
    return { onTooDeep: null }
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key,
        filterTransaction: (tr) => {
          // A document loaded or replaced as a whole is never refused.
          if (tr.getMeta('preventUpdate')) return true
          const range = changedRange(tr)
          if (!range) return true
          const depth = accountDepthBetween(tr.doc, range.from, range.to)
          if (depth <= MAX_CONTENT_VALUE_DEPTH) return true
          this.options.onTooDeep?.()
          return false
        },
      }),
    ]
  },
})

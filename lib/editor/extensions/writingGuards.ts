/**
 * Small rules that keep what the writer makes equal to what a reader is
 * shown, beyond the schema itself:
 * - linked text carries no direction-override characters (the reader
 *   strips them, so a link cannot pretend to point elsewhere);
 * - pasted content is nested at most `MAX_PASTE_NESTING` containers deep
 *   (deeper quotes and lists are lifted out), so linked text in a paste
 *   stays within what the account stores (`AccountDepth` refuses the rest).
 */
import { Extension } from '@tiptap/core'
import {
  Fragment,
  Slice,
  type Node as PMNode,
  type Schema,
} from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const BIDI_CONTROLS = /[‪-‮⁦-⁩]/g
/** Quotes and lists nested inside each other, at most, from a paste: a
 * list in a quote, or a quote in a list item. Linked text inside them is
 * then 6 node levels deep, as deep as the account stores it. */
export const MAX_PASTE_NESTING = 3

const CONTAINERS = new Set([
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
])

/** HTML elements nested at most this deep reach the paste parser. */
export const MAX_PASTE_HTML_DEPTH = 64

/**
 * Pasted HTML with every element deeper than `max` replaced by a paragraph
 * of its text, so a hostile paste cannot exhaust the parser. Walks without
 * recursion; returns the HTML unchanged when it is shallow enough.
 */
export function capHtmlDepth(html: string, max = MAX_PASTE_HTML_DEPTH): string {
  if (typeof DOMParser === 'undefined') return html
  // Far too deep even to build as a document: keep the words only.
  if (tagDepth(html) > max * 4) return asParagraphs(html)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const tooDeep: Element[] = []
  const stack: [Element, number][] = [[doc.body, 0]]
  while (stack.length) {
    const [el, depth] = stack.pop()!
    for (const child of Array.from(el.children)) {
      if (depth + 1 > max) tooDeep.push(child)
      else stack.push([child, depth + 1])
    }
  }
  if (!tooDeep.length) return html
  for (const el of tooDeep) {
    const words: string[] = []
    const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */)
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      words.push(node.nodeValue ?? '')
    const p = doc.createElement('p')
    p.textContent = words.join(' ')
    el.replaceWith(p)
  }
  return doc.body.innerHTML
}

/**
 * Lifts nodes nested deeper than `max` containers out to that depth: their
 * text stays, in order, as the blocks they held.
 */
export function flattenDeep(
  fragment: Fragment,
  schema: Schema,
  max: number
): Fragment {
  const walk = (frag: Fragment, depth: number): PMNode[] => {
    const out: PMNode[] = []
    frag.forEach((node) => {
      if (!CONTAINERS.has(node.type.name)) {
        out.push(node)
        return
      }
      if (depth >= max) {
        // Too deep: keep the blocks inside, without the container.
        out.push(...walk(node.content, depth).filter((n) => n.isBlock))
        return
      }
      const inner = walk(node.content, depth + 1)
      const rebuilt = node.type.validContent(Fragment.from(inner))
        ? node.copy(Fragment.from(inner))
        : null
      if (rebuilt) out.push(rebuilt)
      else out.push(...inner.filter((n) => n.isBlock))
    })
    return out
  }
  void schema
  return Fragment.from(walk(fragment, 0))
}

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/** The deepest nesting of tags in HTML text, counted without parsing it. */
export function tagDepth(html: string): number {
  let depth = 0
  let deepest = 0
  for (const match of html.matchAll(
    /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)[^>]*?(\/?)>/g
  )) {
    const [, closing, name, selfClosing] = match
    if (VOID_TAGS.has(name!.toLowerCase()) || selfClosing) continue
    depth += closing ? -1 : 1
    if (depth > deepest) deepest = depth
  }
  return deepest
}

/** The text of HTML, tags removed, as escaped paragraphs. */
function asParagraphs(html: string): string {
  const text = new DOMParser().parseFromString(
    html.replace(/<[^>]*>/g, ' '),
    'text/html'
  ).body.textContent
  const escape = (t: string) =>
    t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return (text ?? '')
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((part) => `<p>${escape(part)}</p>`)
    .join('')
}

function linkedBidiRanges(doc: PMNode): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = []
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return
    if (!node.marks.some((m) => m.type.name === 'link')) return
    for (const match of node.text.matchAll(BIDI_CONTROLS)) {
      const from = pos + (match.index ?? 0)
      ranges.push({ from, to: from + match[0].length })
    }
  })
  return ranges
}

export const WritingGuards = Extension.create({
  name: 'writingGuards',

  addProseMirrorPlugins() {
    const schema = this.editor.schema
    return [
      new Plugin({
        key: new PluginKey('writingGuards'),
        props: {
          transformPastedHTML: (html) => capHtmlDepth(html),
          transformPasted: (slice) => {
            const flat = flattenDeep(slice.content, schema, MAX_PASTE_NESTING)
            return flat.eq(slice.content) ? slice : Slice.maxOpen(flat)
          },
        },
        appendTransaction: (transactions, _old, state) => {
          if (!transactions.some((tr) => tr.docChanged)) return null
          const ranges = linkedBidiRanges(state.doc)
          if (!ranges.length) return null
          const tr = state.tr
          for (const range of ranges.reverse()) tr.delete(range.from, range.to)
          return tr
        },
      }),
    ]
  },
})

/**
 * Focus: every top-level block but the one holding the caret is dimmed.
 * Off by default; `setFocusMode(true)` turns it on.
 */
const focusKey = new PluginKey<boolean>('focusMode')

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    focusMode: { setFocusMode: (on: boolean) => ReturnType }
  }
}

export const FocusMode = Extension.create({
  name: 'focusMode',

  addCommands() {
    return {
      setFocusMode:
        (on) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(focusKey, on))
          return true
        },
    }
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<boolean>({
        key: focusKey,
        state: {
          init: () => false,
          apply: (tr, on) => {
            const next = tr.getMeta(focusKey)
            return typeof next === 'boolean' ? next : on
          },
        },
        props: {
          attributes: (state): Record<string, string> =>
            focusKey.getState(state) ? { 'data-focus-mode': 'on' } : {},
          decorations: (state) => {
            if (!focusKey.getState(state)) return null
            const { $from } = state.selection
            if ($from.depth < 1) return null
            const start = $from.before(1)
            const node = state.doc.nodeAt(start)
            if (!node) return null
            return DecorationSet.create(state.doc, [
              Decoration.node(start, start + node.nodeSize, {
                class: 'qt-write__current',
              }),
            ])
          },
        },
      }),
    ]
  },
})

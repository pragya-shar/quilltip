import type { JSONContent } from '@tiptap/core'

/**
 * The editor's document as it is stored: its JSON without attributes left
 * at their empty default (null), without a list start of 1, and without
 * marks on a line break (the editor lets a break inside italic text carry
 * the mark; it has no effect, and the reader keeps marks on text only).
 * These are the only differences between the editor's JSON and what the
 * reader keeps; anything else would be a schema difference, which the
 * round-trip test reports.
 */
export function storedDoc(json: JSONContent): JSONContent {
  const clean = (node: JSONContent): JSONContent => {
    const out: JSONContent = { type: node.type }
    if (node.attrs) {
      const attrs: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(node.attrs)) {
        if (value === null || value === undefined) continue
        if (node.type === 'orderedList' && key === 'start' && value === 1)
          continue
        attrs[key] = value
      }
      if (Object.keys(attrs).length) out.attrs = attrs
    }
    if (typeof node.text === 'string') out.text = node.text
    if (node.marks?.length && node.type === 'text')
      out.marks = node.marks.map((mark) => {
        const attrs = Object.fromEntries(
          Object.entries(mark.attrs ?? {}).filter(
            ([, value]) => value !== null && value !== undefined
          )
        )
        return Object.keys(attrs).length
          ? { type: mark.type, attrs }
          : { type: mark.type }
      })
    if (node.content?.length) out.content = node.content.map(clean)
    return out
  }
  const doc = clean(json)
  return { type: 'doc', content: doc.content ?? [] }
}

/**
 * A document as the editor opens it: an empty one (a new draft is stored
 * with no blocks) gets one empty paragraph, the place the caret and the
 * "Start writing" line go. Nothing else changes.
 */
export function editableDoc(doc: JSONContent): JSONContent {
  if (doc.content?.length) return doc
  return { ...doc, type: 'doc', content: [{ type: 'paragraph' }] }
}

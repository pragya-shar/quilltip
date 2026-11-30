import type { JSONContent } from '@tiptap/core'

/*
 * Counting a draft's words and finding its first line, by the account's
 * own rule. Kept apart from documentText (which compares documents with
 * the reader's sanitiser) so the desk counts without loading that.
 */

/**
 * The text words are counted in, by the account's own rule (the one
 * `estimateArticleReadingMinutes` uses): marks never split a word; blocks
 * and line breaks do.
 */
export function readingText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const n = node as JSONContent
  if (n.type === 'text' && typeof n.text === 'string') return n.text
  if (n.type === 'hardBreak') return '\n'
  if (!Array.isArray(n.content)) return ''
  const textBlock =
    n.type === 'paragraph' || n.type === 'heading' || n.type === 'codeBlock'
  return n.content.map(readingText).join(textBlock ? '' : '\n\n')
}

/** Words in a document, counted as the account counts them. */
export function wordCount(doc: JSONContent | null | undefined): number {
  return readingText(doc).split(/\s+/).filter(Boolean).length
}

/** The first paragraph with words in it, cut at a word near `max`. */
export function firstLine(
  doc: JSONContent | null | undefined,
  max = 200
): string {
  for (const block of doc?.content ?? []) {
    if (block.type !== 'paragraph') continue
    const text = readingText(block).replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (text.length <= max) return text
    const cut = text.slice(0, max)
    const space = cut.lastIndexOf(' ')
    return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
  }
  return ''
}

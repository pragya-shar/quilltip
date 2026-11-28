import type { JSONContent } from '@tiptap/core'
import { youtubeId } from '@/lib/tiptap/sanitizeReadingDoc'

/**
 * What a writer would miss if it went: the words of a document, in order,
 * and each picture or video by its address. Two documents with the same
 * signature hold the same words and media, whatever their formatting.
 *
 * Used before a stored draft loads into the editor: if the editor's
 * version of it has a different signature, part of the draft cannot be
 * edited here and nothing is changed. When the shared sentence rules land
 * in `lib/passages`, the words part becomes their `canonicalText`.
 */
export function documentSignature(doc: JSONContent | null | undefined): string {
  const parts: string[] = []
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 200) return
    const n = node as JSONContent
    if (n.type === 'text' && typeof n.text === 'string') {
      parts.push(n.text)
      return
    }
    if (n.type === 'image' || n.type === 'resizableImage') {
      parts.push(`\u0000img:${address(n.attrs?.src)}`)
      if (typeof n.attrs?.alt === 'string' && n.attrs.alt.trim())
        parts.push(n.attrs.alt)
      if (typeof n.attrs?.title === 'string' && n.attrs.title.trim())
        parts.push(n.attrs.title)
    } else if (n.type === 'youtube') {
      parts.push(`\u0000video:${videoId(n.attrs?.src)}`)
    } else if (n.type && n.type !== 'doc' && !Array.isArray(n.content)) {
      // A leaf that is not text, other than a break or a rule: an unknown
      // node, which the editor would drop.
      if (!KNOWN_LEAVES.has(n.type)) parts.push(`\u0000${n.type}`)
    }
    if (Array.isArray(n.content))
      for (const child of n.content) walk(child, depth + 1)
  }
  walk(doc, 0)
  return normaliseSpace(parts.join(' '))
}

const KNOWN_LEAVES = new Set([
  'hardBreak',
  'horizontalRule',
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'codeBlock',
])

/** An image by where it lives (origin and path), so spelling differences
 * and query strings do not count. */
function address(value: unknown): string {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  try {
    const url = new URL(raw, 'https://site.invalid')
    return url.origin === 'https://site.invalid'
      ? url.pathname
      : url.origin + url.pathname
  } catch {
    return raw
  }
}

/** A video by its id, whichever address form names it. */
function videoId(value: unknown): string {
  const id = youtubeId(value)
  return id ? `yt:${id}` : `raw:${String(value ?? '')}`
}

/** Spacing never counts as a lost word. */
function normaliseSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The text of a document only (words, no media), for counts. */
export function documentWords(doc: JSONContent | null | undefined): string {
  const parts: string[] = []
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    const n = node as JSONContent
    if (n.type === 'text' && typeof n.text === 'string') parts.push(n.text)
    if (Array.isArray(n.content)) for (const child of n.content) walk(child)
  }
  walk(doc)
  return normaliseSpace(parts.join(' '))
}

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

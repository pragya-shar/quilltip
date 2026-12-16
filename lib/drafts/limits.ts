import type { JSONContent } from '@tiptap/core'
import {
  DocumentTooLarge,
  READING_LIMITS,
  sanitizeReadingDoc,
  type ReadingSources,
} from '@/lib/tiptap/sanitizeReadingDoc'
import {
  MAX_ARRAY_ITEMS,
  MAX_CONTENT_VALUE_DEPTH,
  MAX_DOCUMENT_JSON_BYTES,
  documentJsonBytes,
  documentShapeProblem,
} from '@/convex/lib/write/document'

/** The account's document size limit: its JSON, in UTF-8 bytes. */
export const ACCOUNT_DOCUMENT_BYTES = MAX_DOCUMENT_JSON_BYTES

/** The most entries one list of a stored value may have in the account
 * (its limit for any array): a document with a longer content list is
 * refused whole. */
export const ACCOUNT_LIST_ENTRIES = MAX_ARRAY_ITEMS

/** How deep the account stores a document, in values: an object or an
 * array is one level, so each node level is two. A list nested twice with
 * a link already reaches 16. */
export const ACCOUNT_VALUE_DEPTH = MAX_CONTENT_VALUE_DEPTH

/** The longest title the account stores. */
export const ACCOUNT_TITLE_CHARS = 200

/** A limit's share from which the editor shows the count. */
export const SHOW_LIMIT_FROM = 0.8

export type LimitName =
  | 'size'
  | 'nodes'
  | 'list'
  | 'depth'
  | 'text'
  | 'images'
  | 'embeds'
  | 'title'
  /** Something the account cannot store as it is (a value or a key). */
  | 'shape'
  | 'handle'

export type DocumentMeasure = {
  bytes: number
  nodes: number
  /** The longest content list (paragraphs in the body, items in a list). */
  widest: number
  depth: number
  longestText: number
  images: number
  embeds: number
  titleChars: number
  /** Nesting in values, as the account counts it. */
  valueDepth: number
}

/** The document's nesting in values (objects and arrays), the doc itself
 * being 1, as the account measures it; stops counting past `cap`. */
function valueDepthOf(doc: JSONContent, cap: number): number {
  let deepest = 0
  const stack: [unknown, number][] = [[doc, 1]]
  while (stack.length) {
    const [value, depth] = stack.pop()!
    if (value === null || typeof value !== 'object') continue
    if (depth > deepest) deepest = depth
    if (deepest > cap) return deepest
    for (const child of Array.isArray(value) ? value : Object.values(value))
      stack.push([child, depth + 1])
  }
  return deepest
}

export type LimitReport = {
  measure: DocumentMeasure
  /** The limit used most, as a share of it (0..). */
  closest: { name: LimitName; share: number }
  /** The limit passed, if any: the draft stays on this device. */
  over: LimitName | null
}

/** Sizes of a document in one pass, stopping early once past every limit. */
export function measureDocument(
  title: string,
  doc: JSONContent
): DocumentMeasure {
  let nodes = 0
  let widest = doc.content?.length ?? 0
  let depth = 0
  let longestText = 0
  let images = 0
  let embeds = 0
  const walk = (node: JSONContent, level: number) => {
    nodes++
    if (level > depth) depth = level
    if (node.type === 'resizableImage' || node.type === 'image') images++
    if (node.type === 'youtube') embeds++
    if (typeof node.text === 'string' && node.text.length > longestText)
      longestText = node.text.length
    if (Array.isArray(node.content) && level <= READING_LIMITS.depth + 1) {
      if (node.content.length > widest) widest = node.content.length
      for (const child of node.content) walk(child, level + 1)
    }
  }
  for (const child of doc.content ?? []) walk(child, 2)
  const bytes = documentJsonBytes(doc)
  return {
    bytes,
    nodes,
    widest,
    depth,
    longestText,
    images,
    embeds,
    titleChars: title.length,
    valueDepth: valueDepthOf(doc, 64),
  }
}

/**
 * Whether the account may be sent this document: the account's own checks
 * (`documentShapeProblem`, the size), so it never refuses what this sends,
 * and the reading limits, past which the reader would refuse to show it.
 * Past either, the draft stays on this device and the editor says why.
 */
export function checkLimits(
  title: string,
  doc: JSONContent,
  sources: ReadingSources
): LimitReport {
  const measure = measureDocument(title, doc)
  const shares: [LimitName, number][] = [
    ['size', measure.bytes / ACCOUNT_DOCUMENT_BYTES],
    ['nodes', measure.nodes / READING_LIMITS.nodes],
    ['list', measure.widest / ACCOUNT_LIST_ENTRIES],
    ['title', measure.titleChars / ACCOUNT_TITLE_CHARS],
    [
      'depth',
      Math.max(
        measure.depth / READING_LIMITS.depth,
        measure.valueDepth / ACCOUNT_VALUE_DEPTH
      ),
    ],
    ['text', measure.longestText / READING_LIMITS.textLength],
    ['images', measure.images / READING_LIMITS.images],
    ['embeds', measure.embeds / READING_LIMITS.embeds],
  ]
  const [name, share] = shares.reduce((a, b) => (b[1] > a[1] ? b : a))
  const shape = documentShapeProblem(doc)
  let over: LimitName | null =
    measure.titleChars > ACCOUNT_TITLE_CHARS
      ? 'title'
      : shape?.code === 'document-too-nested'
        ? 'depth'
        : shape?.code === 'document-invalid'
          ? shape.reason === 'array-too-long'
            ? 'list'
            : 'shape'
          : measure.bytes > ACCOUNT_DOCUMENT_BYTES
            ? 'size'
            : null
  if (!over) {
    try {
      sanitizeReadingDoc(doc, sources)
    } catch (error) {
      if (!(error instanceof DocumentTooLarge)) throw error
      over =
        measure.depth > READING_LIMITS.depth
          ? 'depth'
          : measure.longestText > READING_LIMITS.textLength
            ? 'text'
            : measure.images > READING_LIMITS.images
              ? 'images'
              : measure.embeds > READING_LIMITS.embeds
                ? 'embeds'
                : 'nodes'
    }
  }
  return { measure, closest: { name, share }, over }
}

/** The reason a draft stays on this device, in the writer's words. */
export function limitReason(name: LimitName): string {
  switch (name) {
    case 'size':
      return 'This draft is too large to save to your account. Make it shorter, or split it into two articles.'
    case 'nodes':
      return 'This draft has too many paragraphs and pieces to save to your account. Split it into two articles.'
    case 'list':
      return `One list or the body holds more than ${ACCOUNT_LIST_ENTRIES.toLocaleString('en-GB')} paragraphs or items, too many to save to your account. Split it into two articles.`
    case 'title':
      return `The title is longer than ${ACCOUNT_TITLE_CHARS} characters, too long to save to your account. Shorten it.`
    case 'handle':
      return 'Choose a new handle on You to save this draft to your account.'
    case 'shape':
      return 'Part of this draft cannot be saved to your account as it is. Remove the part you pasted last, or start it again.'
    case 'depth':
      return 'Lists and quotes are nested too deeply to save to your account. Flatten some of them.'
    case 'text':
      return 'One paragraph is too long to save to your account. Break it into shorter paragraphs.'
    case 'images':
      return `This draft has more than ${READING_LIMITS.images} pictures. Remove some to save it to your account.`
    case 'embeds':
      return `This draft has more than ${READING_LIMITS.embeds} videos. Remove some to save it to your account.`
  }
}

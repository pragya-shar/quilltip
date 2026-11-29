/**
 * Checks on a draft's TipTap document for the Write backend (`convex/write.ts`).
 *
 * - Size: a document whose JSON is over `MAX_DOCUMENT_JSON_BYTES` (UTF-8) is
 *   refused on save and on publish, and so is one past the reading view's
 *   limits (`READING_LIMITS` in `lib/tiptap/sanitizeReadingDoc.ts`).
 * - Readability (publish): the stored document goes through the reading
 *   sanitiser (`sanitizeReadingDoc`), and it must lose nothing a reader would
 *   see: every node, every character of text, every mark, and every image,
 *   embed and link address the sanitiser accepts. A document that would show
 *   less than the writer wrote is refused (`document-not-readable`).
 *
 *   Normalising is not a loss, so it is not refused: an attribute outside the
 *   allowlist or at its default is dropped, a dimension written as digits
 *   becomes a number, a heading level outside 2 to 4 reads as 2, `image` reads
 *   as `resizableImage`, an embed address is rebuilt from its video id, and the
 *   renderer's own attributes (`loading`, anchors) are added. Readers get the
 *   sanitised form in every case.
 */
import type { JSONContent } from '@tiptap/core'
import { articleReadingText, countWords } from '../../../lib/reading-time'
import {
  DocumentTooLarge,
  READING_NODE_ALIASES,
  sanitizeReadingDoc,
  type ReadingSources,
} from '../../../lib/tiptap/sanitizeReadingDoc'

export const MAX_DOCUMENT_JSON_BYTES = 800 * 1024
/** Longest first line shown on the desk. */
export const FIRST_LINE_MAX = 200

/**
 * Returns the reading form of a document, or throws `DocumentTooLarge` (or
 * an error of that name) when the document is past the reading limits.
 */
export type ReadingSanitizer = (content: unknown) => unknown

/**
 * This deployment's file storage, the origin of `ctx.storage.getUrl`
 * addresses (`CONVEX_CLOUD_URL`), read at call time. The app reads the same
 * origin from `NEXT_PUBLIC_CONVEX_URL` (`deploymentSources`).
 */
export function storageSources(): ReadingSources {
  try {
    const url = new URL(process.env.CONVEX_CLOUD_URL ?? '')
    return {
      storageOrigin:
        url.protocol === 'https:' || url.protocol === 'http:'
          ? url.origin
          : null,
    }
  } catch {
    return { storageOrigin: null }
  }
}

/** The reading view's sanitiser, with this deployment's storage. */
export const READING_SANITIZER: ReadingSanitizer = (content) =>
  sanitizeReadingDoc(content as JSONContent, storageSources())

export type ReadingCheck =
  | { ok: true }
  | { ok: false; code: 'document-too-large' | 'document-not-readable' }

export function documentJsonBytes(content: unknown): number {
  return new TextEncoder().encode(JSON.stringify(content ?? null)).length
}

export function isDocumentTooLarge(content: unknown): boolean {
  return documentJsonBytes(content) > MAX_DOCUMENT_JSON_BYTES
}

/**
 * The deepest `content` value the backend stores. A Convex document nests at
 * most 16 levels (measured on a local backend: "Document is too nested
 * (nested 18 levels deep > maximum nesting 16)"), and the article row is one
 * of them. An object or an array is one level, so each TipTap node level is
 * two (the node and its `content` array). In node levels, counting the doc
 * and the deepest node: 8 when the deepest node is plain text, 7 when it is
 * a node with `attrs` (an image), 6 when it is text with a mark that has
 * `attrs` (a link).
 */
export const MAX_CONTENT_VALUE_DEPTH = 15

/** The most items one array in a stored value may hold (a platform limit). */
export const MAX_ARRAY_ITEMS = 8192

/** Why a document cannot be stored, or null. */
export type DocumentShapeProblem =
  | { code: 'document-too-nested'; maxValueDepth: number }
  | {
      code: 'document-invalid'
      reason: 'not-a-doc' | 'value' | 'key' | 'array-too-long'
      maxItems?: number
    }

/**
 * Checks that `content` is a document the backend stores as given: a plain
 * object with `type: 'doc'`, holding only strings, numbers, booleans, null,
 * plain objects and arrays (no BigInt, no bytes, no key starting with `$` or
 * `_`), no array over `MAX_ARRAY_ITEMS` items and no nesting past
 * `MAX_CONTENT_VALUE_DEPTH`. Walks without recursion and stops at the first
 * problem.
 */
export function documentShapeProblem(
  content: unknown
): DocumentShapeProblem | null {
  if (
    content === null ||
    typeof content !== 'object' ||
    Array.isArray(content) ||
    content instanceof ArrayBuffer ||
    ArrayBuffer.isView(content) ||
    (content as { type?: unknown }).type !== 'doc'
  ) {
    return { code: 'document-invalid', reason: 'not-a-doc' }
  }
  const stack: Array<[unknown, number]> = [[content, 1]]
  while (stack.length > 0) {
    const [value, depth] = stack.pop()!
    const kind = typeof value
    if (kind === 'bigint' || kind === 'function' || kind === 'symbol') {
      return { code: 'document-invalid', reason: 'value' }
    }
    if (value === null || kind !== 'object') continue
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      return { code: 'document-invalid', reason: 'value' }
    }
    if (depth > MAX_CONTENT_VALUE_DEPTH) {
      return {
        code: 'document-too-nested',
        maxValueDepth: MAX_CONTENT_VALUE_DEPTH,
      }
    }
    if (Array.isArray(value)) {
      if (value.length > MAX_ARRAY_ITEMS) {
        return {
          code: 'document-invalid',
          reason: 'array-too-long',
          maxItems: MAX_ARRAY_ITEMS,
        }
      }
      for (const child of value) stack.push([child, depth + 1])
      continue
    }
    for (const [key, child] of Object.entries(value as object)) {
      if (key.startsWith('$') || key.startsWith('_')) {
        return { code: 'document-invalid', reason: 'key' }
      }
      stack.push([child, depth + 1])
    }
  }
  return null
}

type Json = Record<string, unknown>

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Blocks that show nothing while empty; an empty one is not counted. */
const EMPTY_BLOCKS = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'codeBlock',
])

/** The mark types of a text node, sorted; a refused link is no mark. */
function markKey(marks: unknown): string {
  if (!Array.isArray(marks)) return ''
  const types = new Set<string>()
  for (const mark of marks) {
    if (!isJson(mark) || typeof mark.type !== 'string') continue
    types.add(mark.type)
  }
  return [...types].sort().join(',')
}

/**
 * What a reader sees of a document, in order: each text with its marks, each
 * leaf node (image, embed, break, rule, or any unknown one), and the opening
 * and closing of each block that holds something. Attribute values are not
 * part of it, except through the sanitiser dropping a node or mark whose
 * address it refuses.
 */
function readingAtoms(content: unknown): string[] {
  const atoms: string[] = []
  const visit = (node: unknown) => {
    if (!isJson(node) || typeof node.type !== 'string') return
    const type = Object.prototype.hasOwnProperty.call(
      READING_NODE_ALIASES,
      node.type
    )
      ? READING_NODE_ALIASES[node.type]!
      : node.type
    if (type === 'text') {
      if (typeof node.text === 'string' && node.text !== '')
        atoms.push(`text:${markKey(node.marks)}:${node.text}`)
      return
    }
    const children = Array.isArray(node.content) ? node.content : []
    if (children.length === 0) {
      if (!EMPTY_BLOCKS.has(type)) atoms.push(`leaf:${type}`)
      return
    }
    const before = atoms.length
    atoms.push(`open:${type}`)
    children.forEach(visit)
    // A block whose children show nothing shows nothing.
    if (atoms.length === before + 1 && EMPTY_BLOCKS.has(type)) atoms.pop()
    else atoms.push(`close:${type}`)
  }
  visit(content)
  return atoms
}

function sameAtoms(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((atom, i) => atom === b[i])
}

/** The sanitiser's refusal of a document past the reading limits. */
function isTooLarge(error: unknown): boolean {
  return (
    error instanceof DocumentTooLarge ||
    (error instanceof Error && error.name === 'DocumentTooLarge')
  )
}

/** Whether a document may be published as stored. */
export function checkReadingDocument(
  content: unknown,
  sanitize: ReadingSanitizer = READING_SANITIZER
): ReadingCheck {
  if (isDocumentTooLarge(content)) {
    return { ok: false, code: 'document-too-large' }
  }
  let reading: unknown
  try {
    reading = sanitize(content)
  } catch (error) {
    if (isTooLarge(error)) {
      return { ok: false, code: 'document-too-large' }
    }
    throw error
  }
  return sameAtoms(readingAtoms(reading), readingAtoms(content))
    ? { ok: true }
    : { ok: false, code: 'document-not-readable' }
}

/** Whether a sanitiser refuses a document as too large (for saving). */
export function sanitizerFindsTooLarge(
  content: unknown,
  sanitize: ReadingSanitizer = READING_SANITIZER
): boolean {
  try {
    sanitize(content)
    return false
  } catch (error) {
    return isTooLarge(error)
  }
}

function paragraphText(node: Record<string, unknown>): string {
  const parts: string[] = []
  const visit = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    const r = n as Record<string, unknown>
    if (r.type === 'text' && typeof r.text === 'string') parts.push(r.text)
    else if (r.type === 'hardBreak') parts.push(' ')
    else if (Array.isArray(r.content)) r.content.forEach(visit)
  }
  visit(node)
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/**
 * Control characters (C0, DEL, C1) and the bidirectional embedding,
 * override and isolate characters. A first line is shown as plain text in
 * a list: none of these can change how the line around it reads.
 */
const LINE_UNSAFE =
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * Cuts a string at `max` UTF-16 units without splitting a character: a
 * high surrogate left alone at the end is dropped. A stored string must not
 * hold an unpaired surrogate (Convex refuses it).
 */
function cutAt(text: string, max: number): string {
  const cut = text.slice(0, max)
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut
}

/**
 * The text of the first non-empty paragraph, without control or direction
 * characters, cut at `FIRST_LINE_MAX` UTF-16 units on a word, else on a
 * character boundary.
 */
export function firstLineOf(content: unknown): string {
  let found = ''
  const visit = (n: unknown): boolean => {
    if (!n || typeof n !== 'object') return false
    const r = n as Record<string, unknown>
    if (r.type === 'paragraph') {
      found = paragraphText(r)
      return found.length > 0
    }
    return Array.isArray(r.content) && r.content.some(visit)
  }
  visit(content)
  found = found.replace(LINE_UNSAFE, '').replace(/\s+/g, ' ').trim()
  if (found.length <= FIRST_LINE_MAX) return found
  const cut = found.slice(0, FIRST_LINE_MAX + 1)
  const space = cut.lastIndexOf(' ')
  return (
    space > 0 ? cut.slice(0, space) : cutAt(found, FIRST_LINE_MAX)
  ).trimEnd()
}

/** Words, counted as the reading time counts them. */
export function wordsOf(content: unknown): number {
  return countWords(articleReadingText(content))
}

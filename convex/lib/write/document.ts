/**
 * Checks on a draft's TipTap document for the Write backend (`convex/write.ts`).
 *
 * - Size: a document whose JSON is over `MAX_DOCUMENT_JSON_BYTES` (UTF-8), or
 *   past the reading view's limits, is refused on save and on publish.
 * - A draft is stored as sent. A published article is stored in its reading
 *   form (`publishedDocument`): what the reading sanitiser returns, so no
 *   reader of the stored document gets a node, mark, link or image the
 *   reading view would not show.
 * - Readability (publish): the reading form must lose nothing a reader would
 *   see: every node, every character of text, every mark, every picture.
 *   A document that would show less than the writer wrote is refused
 *   (`document-not-readable`). Normalising is not a loss: an attribute
 *   outside the allowlist or at its default is dropped, a dimension written
 *   as digits becomes a number, a heading level outside 2 to 4 reads as 2,
 *   `image` reads as `resizableImage`, an embed address is rebuilt from its
 *   video id.
 */
import type { JSONContent } from '@tiptap/core'
import { articleReadingText, countWords } from '../../../lib/reading-time'
import { UNREADABLE_PICTURE_REFUSAL } from '../../../lib/security/imageSourceRefusal'
import {
  READING_NODE_ALIASES,
  sanitizeReadingDoc,
  type ReadingSources,
} from '../../../lib/tiptap/sanitizeReadingDoc'

export const MAX_DOCUMENT_JSON_BYTES = 800 * 1024
/** Longest first line shown on the desk. */
export const FIRST_LINE_MAX = 200

/**
 * Returns the reading form of a document, or throws an error named
 * `DocumentTooLarge` when the document is past the reading limits.
 */
export type ReadingSanitizer = (content: unknown) => unknown

/** This deployment's file storage, for the images a document may show. */
export function serverReadingSources(): ReadingSources {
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

/** The reading sanitiser (`sanitizeReadingDoc` from `lib/tiptap`). */
export const READING_SANITIZER: ReadingSanitizer = (content) =>
  sanitizeReadingDoc(content as JSONContent, serverReadingSources())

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

const tooLargeError = (error: unknown) =>
  error instanceof Error && error.name === 'DocumentTooLarge'

/** Why a publish stores nothing. */
export type PublishRefusal =
  | 'document-too-large'
  /** Picture publishing requires a configured deployment storage origin. */
  | 'storage-not-configured'
  /** A picture the reading view would not show (another site's, or another
   * deployment's storage): never dropped silently. */
  | 'image-not-allowed'
  /** Text, a node or a mark the reading view would not show. */
  | 'document-not-readable'

/** The picture nodes of a document: the editor's images. */
function pictureCount(content: unknown): number {
  let count = 0
  const stack: unknown[] = [content]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node || typeof node !== 'object') continue
    const record = node as { type?: unknown; content?: unknown }
    if (record.type === 'image' || record.type === 'resizableImage') count++
    if (Array.isArray(record.content)) stack.push(...record.content)
  }
  return count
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

/**
 * Text as a reader sees it, the way the sanitiser reads it: CRLF and CR as
 * LF, no C0 controls other than tab and line feed, and no bidirectional
 * controls (the sanitiser drops them from link text). Invisible either way,
 * so a difference in them is no loss.
 */
const seenText = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u202A-\u202E\u2066-\u2069]/g, '')

/** The mark types of a text node, sorted. */
function markKey(marks: unknown): string {
  if (!Array.isArray(marks)) return ''
  const types = new Set<string>()
  for (const mark of marks)
    if (isJson(mark) && typeof mark.type === 'string') types.add(mark.type)
  return [...types].sort().join(',')
}

/**
 * What a reader sees of a document, in order: each text with its marks, each
 * leaf node (picture, embed, break, rule, or any unknown one), and the
 * opening and closing of each block that holds something. Attribute values
 * are not part of it, except through the sanitiser dropping a node or mark
 * whose address it refuses.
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
      const text = typeof node.text === 'string' ? seenText(node.text) : ''
      if (text !== '') atoms.push(`text:${markKey(node.marks)}:${text}`)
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

/** Whether the reading form shows everything the document holds. */
export function showsEverything(content: unknown, reading: unknown): boolean {
  const a = readingAtoms(content)
  const b = readingAtoms(reading)
  return a.length === b.length && a.every((atom, i) => atom === b[i])
}

/**
 * What a publish stores: the document's reading form, or why nothing is
 * stored. A picture the reading view would not show refuses the publish,
 * with words, and so does a missing storage origin when a picture needs it;
 * any other text, node or mark it would drop refuses it as
 * `document-not-readable`. Only normalising is applied silently.
 */
export function publishedDocument(
  content: unknown,
  sources: ReadingSources = serverReadingSources(),
  sanitize: (content: JSONContent, sources: ReadingSources) => unknown = (
    doc,
    from
  ) => sanitizeReadingDoc(doc, from)
): { ok: true; content: JSONContent } | { ok: false; code: PublishRefusal } {
  if (isDocumentTooLarge(content)) {
    return { ok: false, code: 'document-too-large' }
  }
  const pictures = pictureCount(content)
  let reading: JSONContent
  try {
    reading = sanitize(content as JSONContent, sources) as JSONContent
  } catch (error) {
    if (tooLargeError(error)) return { ok: false, code: 'document-too-large' }
    throw error
  }
  // A picture the reading view drops: an upload with no storage origin to
  // show it from is a missing setting; anything else is a picture the image
  // rule (lib/security/imageSources) would not show. A listed host's picture
  // needs no storage origin.
  if (pictureCount(reading) < pictures) {
    return {
      ok: false,
      code: sources.storageOrigin
        ? 'image-not-allowed'
        : 'storage-not-configured',
    }
  }
  // Anything else the reading view would drop: refused, never lost.
  if (!showsEverything(content, reading)) {
    return { ok: false, code: 'document-not-readable' }
  }
  return { ok: true, content: reading }
}

/** A file storage address (`<origin>/api/storage/<id>`), of any deployment. */
export function isStorageAddress(src: unknown): boolean {
  if (typeof src !== 'string') return false
  try {
    return new URL(src).pathname.startsWith('/api/storage/')
  } catch {
    return false
  }
}

/** A refusal message for the article mutations' string-valued Convex errors. */
export function publishRefusalMessage(code: PublishRefusal): string {
  switch (code) {
    case 'document-too-large':
      return 'Cannot publish: the article is too large'
    case 'storage-not-configured':
      return 'Quilltip cannot publish pictures right now: a setting is missing. Your draft is kept. Nothing was published.'
    case 'image-not-allowed':
      return UNREADABLE_PICTURE_REFUSAL
    case 'document-not-readable':
      return 'Cannot publish: part of this article cannot be shown to readers as it is. Nothing was published.'
  }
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
    return tooLargeError(error)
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

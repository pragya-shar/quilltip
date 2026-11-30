/**
 * What a reader sees of a TipTap document, as a list of "atoms", and the
 * first part of a document its reading form would not show, in the
 * writer's words. One rule for the account (`convex/lib/write/document.ts`,
 * which refuses to publish such a document) and the Publish sheet
 * (`lib/drafts/publishChecks.ts`, which says so before the tap).
 *
 * Normalising is no loss: attributes are not part of an atom, `image` reads
 * as `resizableImage`, and text is read as the sanitiser reads it (line
 * ends, no C0 or bidirectional controls). Attribute values that the reader
 * would change are checked separately (`readingProblem`). No internal
 * name of a part is ever shown. Pure: no browser and no Convex.
 */
import { READING_NODES, READING_NODE_ALIASES } from './sanitizeReadingDoc'

type Json = Record<string, unknown>

/** Bidirectional embedding, override and isolate characters. */
const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g

/** Sentences for what the reader would quietly change. */
export const CAPTION_TOO_LONG =
  'A caption is longer than 500 characters. Shorten it, then publish.'
export const DESCRIPTION_TOO_LONG =
  "A picture's description is longer than 500 characters. Shorten it, then publish."
/** Link words whose direction controls the reader strips: the same words,
 * perhaps in another order (whether the order changes cannot be told
 * here); words of controls only have nothing to show. */
export const reorderedSentence = (words: string) =>
  words
    ? `Readers may see the words “${words}” in a different order. Type the link's words again, then publish.`
    : 'A link has no visible words. Type its words, then publish.'

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const own = (object: object, key: string) =>
  Object.prototype.hasOwnProperty.call(object, key)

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
 * LF, no C0 controls other than tab and line feed. Direction controls are
 * kept: the sanitiser keeps them outside links and strips them from link
 * text, which changes the order readers see, so that is a change of words.
 */
const seenText = (text: string) =>
  text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F]/g, '')

const nodeType = (type: string) =>
  own(READING_NODE_ALIASES, type) ? READING_NODE_ALIASES[type]! : type

/** The mark types of a text node, sorted. */
function markTypes(marks: unknown): string[] {
  if (!Array.isArray(marks)) return []
  const types = new Set<string>()
  for (const mark of marks)
    if (isJson(mark) && typeof mark.type === 'string') types.add(mark.type)
  return [...types].sort()
}

/** One thing a reader sees, with where it sits (for the words). */
type Atom = {
  key: string
  type: string
  /** The enclosing node's type ('doc' at the top). */
  parent: string
  /** Text: its words and its marks. */
  text?: string
  marks?: string[]
  /** A node: the first words it holds, for the quote. */
  words?: string
}

function firstWords(node: Json): string {
  const stack: unknown[] = [node]
  while (stack.length) {
    const next = stack.shift()
    if (!isJson(next)) continue
    if (next.type === 'text' && typeof next.text === 'string') {
      const text = seenText(next.text).trim()
      if (text) return text
    }
    if (Array.isArray(next.content)) stack.push(...next.content)
  }
  return ''
}

function atomsOf(content: unknown): Atom[] {
  const atoms: Atom[] = []
  const visit = (node: unknown, parent: string) => {
    if (!isJson(node) || typeof node.type !== 'string') return
    const type = nodeType(node.type)
    if (type === 'text') {
      const text = typeof node.text === 'string' ? seenText(node.text) : ''
      if (text === '') return
      const marks = markTypes(node.marks)
      atoms.push({
        key: `text:${marks.join(',')}:${text}`,
        type,
        parent,
        text,
        marks,
      })
      return
    }
    const children = Array.isArray(node.content) ? node.content : []
    // The document itself is no part a reader sees: only what it holds.
    if (type === 'doc') {
      for (const child of children) visit(child, type)
      return
    }
    if (children.length === 0) {
      if (!EMPTY_BLOCKS.has(type))
        atoms.push({ key: `leaf:${type}`, type, parent })
      return
    }
    const before = atoms.length
    atoms.push({ key: `open:${type}`, type, parent, words: firstWords(node) })
    for (const child of children) visit(child, type)
    // A block whose children show nothing shows nothing.
    if (atoms.length === before + 1 && EMPTY_BLOCKS.has(type)) atoms.pop()
    else atoms.push({ key: `close:${type}`, type, parent })
  }
  visit(content, 'doc')
  return atoms
}

/**
 * What a reader sees of a document, in order: each text with its marks, each
 * leaf node (picture, embed, break, rule, or any unknown one), and the
 * opening and closing of each block that holds something.
 */
export function readingAtoms(content: unknown): string[] {
  return atomsOf(content).map((atom) => atom.key)
}

/** Whether the reading form shows everything the document holds. */
export function showsEverything(content: unknown, reading: unknown): boolean {
  const a = readingAtoms(content)
  const b = readingAtoms(reading)
  return a.length === b.length && a.every((atom, i) => atom === b[i])
}

/** Plain names of the parts readers do see, for "a {part} inside a {place}". */
const PLAIN = new Map<string, string>([
  ['paragraph', 'paragraph'],
  ['heading', 'heading'],
  ['blockquote', 'quote'],
  ['bulletList', 'list'],
  ['orderedList', 'list'],
  ['listItem', 'list item'],
  ['codeBlock', 'code block'],
  ['hardBreak', 'line break'],
  ['horizontalRule', 'divider'],
  ['resizableImage', 'picture'],
  ['youtube', 'video'],
  ['table', 'table'],
  ['tableRow', 'table'],
  ['tableCell', 'table'],
  ['tableHeader', 'table'],
])

/** Parts readers never show, wherever they are. */
const NEVER = new Map<string, string>([
  ['table', 'a table'],
  ['tableRow', 'a table'],
  ['tableCell', 'a table'],
  ['tableHeader', 'a table'],
  ['mention', 'a mention'],
  ['taskList', 'a checklist'],
  ['taskItem', 'a checklist'],
  ['iframe', 'an embedded page'],
])

/** Style names, for "the {style} on “{words}”". */
const STYLES = new Map<string, string>([
  ['bold', 'bold'],
  ['italic', 'italics'],
  ['underline', 'underline'],
  ['strike', 'strikethrough'],
  ['code', 'code style'],
  ['highlight', 'highlight'],
  ['textStyle', 'colour or size'],
  ['subscript', 'subscript'],
  ['superscript', 'superscript'],
])

/** At most 40 characters, cut at a space where there is one. */
export function snippet(text: string): string {
  const flat = text.replace(DIRECTION_CONTROLS, '').replace(/\s+/g, ' ').trim()
  if (flat.length <= 40) return flat
  const cut = flat.slice(0, 39)
  const space = cut.lastIndexOf(' ')
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`
}

const article = (word: string) => (/^[aeiou]/.test(word) ? 'an' : 'a')

/** Whether the reader takes `type` inside `parent`. */
function allowedIn(parent: string, type: string): boolean {
  const children: readonly string[] = own(READING_NODES, parent)
    ? READING_NODES[parent as keyof typeof READING_NODES].children
    : []
  return children.includes(type)
}

/** What the writer reads for a node readers do not get. */
function nodeWords(atom: Atom): string {
  const never = NEVER.get(atom.type)
  if (never) return never
  const name = PLAIN.get(atom.type)
  if (name) {
    // Where readers do not take it.
    if (!allowedIn(atom.parent, atom.type)) {
      if (atom.type === 'listItem') return 'a list item outside a list'
      const place = PLAIN.get(atom.parent) ?? 'part'
      return `${article(name)} ${name} inside ${article(place)} ${place}`
    }
    if (atom.type === 'youtube') return 'a video readers cannot play'
    return `${article(name)} ${name} readers cannot show`
  }
  // A kind the reader does not know: never its name, its words if any.
  return atom.words
    ? `a part readers cannot show (“${snippet(atom.words)}”)`
    : 'a part readers cannot show'
}

/** What the writer reads for a style or a link readers do not get. */
function markWords(atom: Atom, kept: Set<string>): string {
  const words = `“${snippet(atom.text ?? '')}”`
  const lost = (atom.marks ?? []).find((mark) => !kept.has(mark))
  const inCode =
    atom.parent === 'codeBlock' || (atom.marks ?? []).includes('code')
  if (!lost) return `the words ${words}`
  if (lost === 'link')
    return inCode
      ? `the link on ${words} inside code`
      : `the link on ${words}, which readers cannot open`
  const style = STYLES.get(lost)
  if (!style) return `a style on ${words}`
  return inCode && lost !== 'code'
    ? `the ${style} on ${words} inside code`
    : `the ${style} on ${words}`
}

/**
 * The first part of `content` that its reading form does not show, in the
 * writer's words, with whether it is a picture (whose own refusals apply),
 * or null when it shows everything.
 */
export function firstUnseen(
  content: unknown,
  reading: unknown
): { words: string; picture: boolean; sentence?: string } | null {
  const a = atomsOf(content)
  const b = atomsOf(reading)
  let i = 0
  while (i < a.length && i < b.length && a[i]!.key === b[i]!.key) i++
  if (i === a.length && i === b.length) return null
  if (i === a.length) return { words: 'part of the article', picture: false }
  // A block readers show in its place that is missing only because what it
  // held was dropped (a quote that held only a refused picture): the cause
  // is inside it.
  let at = i
  while (
    at + 1 < a.length &&
    a[at]!.key.startsWith('open:') &&
    EMPTY_BLOCKS.has(a[at]!.type) &&
    allowedIn(a[at]!.parent, a[at]!.type)
  )
    at++
  const atom = a[at]!
  if (atom.type !== 'text')
    return {
      words: nodeWords(atom),
      picture:
        atom.type === 'resizableImage' && NEVER.get(atom.parent) === undefined,
    }
  const other = at === i ? b[i] : undefined
  // The same words with fewer styles: the style is what is lost. Other
  // words, or none: the words are.
  if (!other || other.type !== 'text' || other.text !== atom.text) {
    // The same letters without their direction controls: readers see the
    // words, in another order.
    const visible = (atom.text ?? '').replace(DIRECTION_CONTROLS, '')
    // Format characters alone (zero-width spaces, joiners) show nothing.
    const reordered =
      visible.replace(/\p{Cf}/gu, '') === '' ||
      (other?.type === 'text' && visible === other.text)
    return reordered
      ? {
          words: `the words “${snippet(atom.text ?? '')}”`,
          picture: false,
          sentence: reorderedSentence(
            snippet(atom.text ?? '').replace(/\p{Cf}/gu, '') === ''
              ? ''
              : snippet(atom.text ?? '')
          ),
        }
      : { words: `the words “${snippet(atom.text ?? '')}”`, picture: false }
  }
  return { words: markWords(atom, new Set(other.marks)), picture: false }
}

/** The first unseen part's words, or null. */
export function firstUnseenPart(
  content: unknown,
  reading: unknown
): string | null {
  return firstUnseen(content, reading)?.words ?? null
}

/**
 * What a document asks that the reader would quietly change, in its own
 * sentence, or null: a caption or a description cut at 500
 * characters, or two links on the same words. (A list start the reader
 * cannot use reads as 1 in the editor and on the page alike: no loss.)
 */
export function readingProblem(content: unknown): string | null {
  const max = 500
  const stack: unknown[] = [content]
  while (stack.length) {
    const node = stack.shift()
    if (!isJson(node) || typeof node.type !== 'string') continue
    const type = nodeType(node.type)
    const attrs = isJson(node.attrs) ? node.attrs : {}
    if (type === 'resizableImage') {
      // Cut as the reader cuts (at 500); only words lost count, not spaces.
      const cut = (value: unknown) =>
        typeof value === 'string' &&
        value.trim() !== '' &&
        value.slice(0, max).trimEnd() !== value.trimEnd()
      if (cut(attrs.title)) return CAPTION_TOO_LONG
      if (cut(attrs.alt)) return DESCRIPTION_TOO_LONG
    }
    if (type === 'text' && Array.isArray(node.marks)) {
      const links = node.marks.filter(
        (mark) => isJson(mark) && mark.type === 'link'
      )
      const words = typeof node.text === 'string' ? node.text : ''
      if (links.length > 1)
        return `“${snippet(seenText(words))}” has two links. Keep one, then publish.`
    }
    if (Array.isArray(node.content)) stack.push(...node.content)
  }
  return null
}

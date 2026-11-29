/**
 * What a reader sees of a TipTap document, as a list of "atoms", and the
 * first part of a document its reading form would not show. One rule for
 * the account (`convex/lib/write/document.ts`, which refuses to publish such
 * a document) and the Publish sheet (`lib/drafts/publishChecks.ts`, which
 * says so before the tap).
 *
 * Normalising is no loss: attributes are not part of an atom, `image` reads
 * as `resizableImage`, and text is read as the sanitiser reads it (line
 * ends, no C0 or bidirectional controls). Pure: no browser and no Convex.
 */
import { READING_NODE_ALIASES } from './sanitizeReadingDoc'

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
    .replace(/[\u0000-\u0008\u000B-\u001F‪-‮⁦-⁩]/g, '')

/** The mark types of a text node, sorted. */
function markKey(marks: unknown): string {
  if (!Array.isArray(marks)) return ''
  const types = new Set<string>()
  for (const mark of marks)
    if (isJson(mark) && typeof mark.type === 'string') types.add(mark.type)
  return [...types].sort().join(',')
}

const nodeType = (type: string) =>
  Object.prototype.hasOwnProperty.call(READING_NODE_ALIASES, type)
    ? READING_NODE_ALIASES[type]!
    : type

/**
 * What a reader sees of a document, in order: each text with its marks, each
 * leaf node (picture, embed, break, rule, or any unknown one), and the
 * opening and closing of each block that holds something. Attribute values
 * are not part of it, except through the sanitiser dropping a node or mark
 * whose address it refuses.
 */
export function readingAtoms(content: unknown): string[] {
  const atoms: string[] = []
  const visit = (node: unknown) => {
    if (!isJson(node) || typeof node.type !== 'string') return
    const type = nodeType(node.type)
    if (type === 'text') {
      const text = typeof node.text === 'string' ? seenText(node.text) : ''
      if (text !== '') atoms.push(`text:${markKey(node.marks)}:${text}`)
      return
    }
    const children = Array.isArray(node.content) ? node.content : []
    // The document itself is no part a reader sees: only what it holds.
    if (type === 'doc') {
      children.forEach(visit)
      return
    }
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

const NODE_WORDS: Record<string, string> = {
  table: 'a table',
  tableRow: 'a table',
  tableCell: 'a table',
  tableHeader: 'a table',
  mention: 'a mention',
  youtube: 'a video readers cannot play',
  resizableImage: 'a picture readers cannot see',
  listItem: 'a list item outside a list',
  taskList: 'a checklist',
  taskItem: 'a checklist',
  iframe: 'an embedded page',
}

const MARK_WORDS: Record<string, string> = {
  link: 'a link to an address readers cannot open',
  highlight: 'highlighted text',
  textStyle: 'coloured or resized text',
  subscript: 'subscript text',
  superscript: 'superscript text',
}

/** At most 40 characters, cut at a space where there is one. */
function snippet(text: string): string {
  if (text.length <= 40) return text
  const cut = text.slice(0, 39)
  const space = cut.lastIndexOf(' ')
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/**
 * The first part of `content` that its reading form does not show, in
 * words ("a table", "highlighted text (“Bright”)"), or null when it shows
 * everything.
 */
export function firstUnseenPart(
  content: unknown,
  reading: unknown
): string | null {
  const a = readingAtoms(content)
  const b = readingAtoms(reading)
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (i === a.length) return i === b.length ? null : 'part of the article'
  const atom = a[i]!
  const [kind, ...rest] = atom.split(':')
  if (kind === 'open' || kind === 'leaf' || kind === 'close') {
    const type = rest.join(':')
    return NODE_WORDS[type] ?? `a part readers are not shown (“${type}”)`
  }
  // Text: its words are gone, or a mark of it is.
  const marks = rest[0] ?? ''
  const text = rest.slice(1).join(':')
  const other = b[i]
  const enclosing = [...a.slice(0, i)]
    .reverse()
    .find((x) => x.startsWith('open:'))
  if (other?.startsWith('text:') && other.endsWith(`:${text}`)) {
    const kept = new Set(other.split(':')[1]!.split(',').filter(Boolean))
    const lost = marks.split(',').find((m) => m && !kept.has(m))
    if (enclosing === 'open:codeBlock')
      return `styling inside code (“${snippet(text)}”)`
    if (lost)
      return `${MARK_WORDS[lost] ?? `“${lost}” styling`} (“${snippet(text)}”)`
  }
  return `the words “${snippet(text)}”`
}

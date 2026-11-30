/**
 * A shared line, drawn in the article's server HTML: its text wrapped in the
 * chosen mark (the same `mark.qt-mark[data-state="chosen"]` the line engine
 * paints), so the page shows the line from its first paint, before any of
 * the page's code loads. `SHARED_LINE_PLACE_SCRIPT` then puts it at the
 * reading line before paint, and the line engine adopts it when it loads
 * (`adoptSharedLine`).
 *
 * Offsets count the body's text as the page's text index does
 * (`hooks/read/passageOffsets.ts`): every text node's characters in
 * document order, as UTF-16 units, except inside `figcaption` or an element
 * with `data-read-skip`. Server only: it reads the HTML string that
 * `renderReadingHtml` writes.
 */
import { normalizePassageText } from '@/lib/passages/sentences'
import { SHARED_LINE_ATTR, SHARED_LINE_ID } from './sharedLinePlace'

/** Elements with no content and no end tag. */
const VOID = new Set([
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
  'source',
  'track',
  'wbr',
])

/** The character references the reading HTML can hold. */
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

const TOKEN = /<!--[\s\S]*?-->|<\/?([A-Za-z][\w:-]*)([^>]*)>|[^<]+/g
const REFERENCE = /&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g

/** A text token as pieces: each with its raw source and its decoded text.
 * Null when it holds a reference this file does not know. */
function piecesOf(raw: string): { raw: string; text: string }[] | null {
  const pieces: { raw: string; text: string }[] = []
  let last = 0
  for (const match of raw.matchAll(REFERENCE)) {
    const at = match.index!
    for (const char of raw.slice(last, at).split(''))
      pieces.push({ raw: char, text: char })
    const name = match[1]!
    let text: string | undefined
    if (name.startsWith('#x'))
      text = String.fromCodePoint(parseInt(name.slice(2), 16))
    else if (name.startsWith('#'))
      text = String.fromCodePoint(parseInt(name.slice(1), 10))
    else text = NAMED[name]
    if (text === undefined) return null
    pieces.push({ raw: match[0], text })
    last = at + match[0].length
  }
  for (const char of raw.slice(last).split(''))
    pieces.push({ raw: char, text: char })
  return pieces
}

/**
 * The reading HTML with the line `[startOffset, endOffset)` wrapped in the
 * chosen mark, or null when the line cannot be drawn exactly: offsets out of
 * the text, text that does not read the line (compared normalised, as the
 * line engine compares it), or HTML this file does not read.
 */
export function markSharedLine(
  html: string,
  line: { startOffset: number; endOffset: number; text: string }
): string | null {
  const { startOffset: start, endOffset: end } = line
  if (!(start >= 0 && end > start)) return null
  // Open elements, each with whether its text is skipped.
  const open: { tag: string; skip: boolean }[] = []
  let seen = 0
  let read = ''
  let pieces = 0
  let out = ''
  for (const match of html.matchAll(TOKEN)) {
    const token = match[0]
    const tag = match[1]?.toLowerCase()
    if (token.startsWith('<!--')) {
      out += token
      continue
    }
    if (tag) {
      out += token
      if (token.startsWith('</')) {
        // Close up to the matching element.
        const at = open.map((element) => element.tag).lastIndexOf(tag)
        if (at >= 0) open.length = at
      } else if (!VOID.has(tag) && !token.endsWith('/>')) {
        const parentSkip = open.at(-1)?.skip ?? false
        const skip =
          parentSkip ||
          tag === 'figcaption' ||
          /\sdata-read-skip(\s|=|\/|$)/.test(match[2] ?? '')
        open.push({ tag, skip })
      }
      continue
    }
    if (token.startsWith('<')) return null
    if (open.at(-1)?.skip) {
      out += token
      continue
    }
    const parts = piecesOf(token)
    if (!parts) return null
    let inside = false
    for (const part of parts) {
      const here = seen >= start && seen < end
      if (here && !inside) {
        out += `<mark class="qt-mark" data-state="chosen" ${SHARED_LINE_ATTR}=""${pieces === 0 ? ` id="${SHARED_LINE_ID}"` : ''}>`
        inside = true
        pieces++
      } else if (!here && inside) {
        out += '</mark>'
        inside = false
      }
      out += part.raw
      if (here) read += part.text
      seen += part.text.length
    }
    if (inside) out += '</mark>'
  }
  if (end > seen || pieces === 0) return null
  if (normalizePassageText(read) !== normalizePassageText(line.text))
    return null
  return out
}

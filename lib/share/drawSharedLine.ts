/**
 * A shared line drawn in the article's HTML: its text wrapped in the chosen
 * mark (the same `mark.qt-mark[data-state="chosen"]` the line engine
 * paints), so the page shows the line from its first paint, before any of
 * the page's code loads. `SHARED_LINE_PLACE_SCRIPT` then puts it at the
 * reading line before paint, and the line engine adopts it when it loads
 * (`adoptSharedLine`).
 *
 * The HTML is parsed into a DOM, never scanned as a string: the mark goes
 * around text nodes only, so it can never land inside a tag or an
 * attribute value (an image's alt or title holds a writer's free text,
 * `>` and the line's own words included). Offsets count text nodes as the
 * page's text index does (`hooks/read/passageOffsets.ts`): every text
 * node's characters in document order, as UTF-16 units, except inside
 * `SKIP_SELECTOR` (`figcaption`, `[data-read-skip]`).
 *
 * DOM-generic: `markSharedLine.ts` gives it the server's document, the read
 * fixture an inert one of the browser's. The document must not run
 * scripts or load resources (an `<img>` parsed into it must do nothing).
 */
import { SKIP_SELECTOR } from '@/hooks/read/passageOffsets'
import { normalizePassageText } from '@/lib/passages/sentences'
import { SHARED_LINE_ATTR, SHARED_LINE_ID } from './sharedLinePlace'

const ELEMENT_NODE = 1
const TEXT_NODE = 3

/** The body's text nodes in document order, skipped subtrees left out. */
function textNodesOf(root: Element): Text[] {
  const found: Text[] = []
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === TEXT_NODE) found.push(child as Text)
      else if (
        child.nodeType === ELEMENT_NODE &&
        !(child as Element).matches(SKIP_SELECTOR)
      )
        walk(child)
    }
  }
  walk(root)
  return found
}

/** A container holding `html`, parsed in `doc`. */
function parse(doc: Document, html: string): HTMLElement {
  const root = doc.createElement('div')
  root.innerHTML = html
  return root
}

/**
 * The reading HTML with the line `[startOffset, endOffset)` wrapped in the
 * chosen mark, or null when the line cannot be drawn exactly: offsets out of
 * the text, or text under them that does not read the line (compared
 * normalised, as the line engine compares it). The result is checked once
 * more: parsed again with the marks taken out, it must serialise exactly as
 * the input does (every element and attribute the same), else null. Null
 * draws nothing on the page; the line engine chooses the line once it
 * loads.
 */
export function drawSharedLine(
  doc: Document,
  html: string,
  line: { startOffset: number; endOffset: number; text: string }
): string | null {
  const { startOffset: start, endOffset: end } = line
  if (!(Number.isInteger(start) && Number.isInteger(end))) return null
  if (!(start >= 0 && end > start)) return null
  const root = parse(doc, html)
  const before = root.innerHTML
  const nodes = textNodesOf(root)

  // The parts of text nodes inside the line, cut out as whole nodes.
  const pieces: Text[] = []
  let seen = 0
  for (const node of nodes) {
    const from = seen
    seen += node.length
    if (seen <= start || from >= end) continue
    const cutEnd = Math.min(end, seen) - from
    const cutStart = Math.max(start, from) - from
    if (cutEnd < node.length) node.splitText(cutEnd)
    pieces.push(cutStart > 0 ? node.splitText(cutStart) : node)
  }
  if (end > seen || pieces.length === 0) return null
  const read = pieces.map((piece) => piece.data).join('')
  if (normalizePassageText(read) !== normalizePassageText(line.text))
    return null

  pieces.forEach((piece, index) => {
    const mark = doc.createElement('mark')
    mark.setAttribute('class', 'qt-mark')
    mark.setAttribute('data-state', 'chosen')
    mark.setAttribute(SHARED_LINE_ATTR, '')
    if (index === 0) mark.setAttribute('id', SHARED_LINE_ID)
    piece.parentNode!.insertBefore(mark, piece)
    mark.appendChild(piece)
  })
  const out = root.innerHTML

  // Parsed again as a page would: the same marks over the same text, and
  // with them taken out, exactly the input.
  const again = parse(doc, out)
  const marks = Array.from(again.querySelectorAll(`mark[${SHARED_LINE_ATTR}]`))
  if (marks.length !== pieces.length) return null
  if (marks.map((mark) => mark.textContent).join('') !== read) return null
  for (const mark of marks) mark.replaceWith(...Array.from(mark.childNodes))
  if (again.innerHTML !== before) return null
  return out
}

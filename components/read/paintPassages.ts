import { rangeAt, splitTextAt, wholeNodesOf } from '@/hooks/read/passageOffsets'

export type PaintedSpan = { startOffset: number; endOffset: number }

/** What this visit has to draw over the server text. */
export type PaintedLines = {
  /** The line the tip bar will tip: an ink underline (and a margin tick). */
  chosen: PaintedSpan | null
  /** Lines kept on this visit: a marker-ink underline. */
  kept: PaintedSpan[]
  /** Lines this reader tipped on this visit: full marker and a ✓. */
  tipped: PaintedSpan[]
  /** The keyboard's sentence cursor: an outline, never a choice. */
  cursor?: PaintedSpan | null
}

const CHOSEN = 'qt-read-chosen'
const KEPT = 'qt-read-kept'

type HighlightRegistry = Map<string, unknown>
type HighlightConstructor = new (...ranges: Range[]) => unknown

function registry(): {
  highlights: HighlightRegistry
  Highlight: HighlightConstructor
} | null {
  const css = globalThis.CSS as unknown as
    | { highlights?: HighlightRegistry }
    | undefined
  const Highlight = (globalThis as { Highlight?: HighlightConstructor })
    .Highlight
  return css?.highlights && Highlight
    ? { highlights: css.highlights, Highlight }
    : null
}

/**
 * Wraps whole text nodes in elements made by `make`. A node's text and
 * identity do not change by moving it into a mark, so lists read from one
 * index before any wrap stay true; a node in two lists is wrapped twice,
 * the later mark inside the earlier.
 */
function wrapNodes(
  nodes: readonly Text[],
  make: () => HTMLElement
): HTMLElement[] {
  const marks: HTMLElement[] = []
  for (const node of nodes) {
    if (!node.length || !node.parentNode) continue
    const mark = make()
    node.parentNode.insertBefore(mark, node)
    mark.appendChild(node)
    marks.push(mark)
  }
  return marks
}

/** Removes what `wrap` and the ✓ added, leaving the server text as it was. */
function unwrap(added: HTMLElement[]) {
  for (const node of added) {
    const parent = node.parentNode
    if (!parent) continue
    if (node.dataset.readCheck !== undefined) node.remove()
    else node.replaceWith(...Array.from(node.childNodes))
    parent.normalize()
  }
}

const element = (
  tag: string,
  className: string,
  attrs: Record<string, string> = {}
) => {
  const node = document.createElement(tag)
  node.className = className
  node.dataset.readPaint = ''
  for (const [name, value] of Object.entries(attrs))
    node.setAttribute(name, value)
  return node
}

/**
 * The system's mark (`PassageMark`), as plain elements over server text.
 * A tipped line says "You tipped this line" through its check's words
 * (read in every engine), not `aria-description`.
 */
const passageMark = (state: 'mine' | 'kept' | 'chosen') => () =>
  element('mark', 'qt-mark', { 'data-state': state })

/**
 * A tipped line: the system's `mine` mark (full marker), then its check in
 * marker-ink, and "You tipped this line" for screen readers. Marker on
 * paper is 1.1:1, so the fill never carries the meaning alone. The check is
 * skipped by the text offsets (`data-read-skip`), so lines chosen later
 * still line up.
 */
function markTipped(nodes: readonly Text[]): HTMLElement[] {
  const marks = wrapNodes(nodes, passageMark('mine'))
  const last = marks.at(-1)
  if (!last) return marks
  const check = element('span', 'qt-mark__check', { 'data-read-skip': '' })
  check.dataset.readCheck = ''
  const glyph = document.createElement('span')
  glyph.setAttribute('aria-hidden', 'true')
  glyph.textContent = '✓'
  const words = document.createElement('span')
  words.className = 'qt-visually-hidden'
  words.textContent = ' You tipped this line.'
  check.append(glyph, words)
  last.after(check)
  return [...marks, check]
}

/**
 * Draws the chosen, kept and tipped lines and the keyboard cursor over the
 * server text, as the system's marks (`mark.qt-mark[data-state]`). While a
 * native selection is live, changing the text would disturb it, so the
 * chosen and kept lines then use custom highlights where the engine has
 * them, and nothing otherwise until the selection settles. Tipped lines are
 * drawn after acceptance, when the selection has been cleared. Returns the
 * cleanup.
 */
export function paintPassages(
  body: HTMLElement,
  lines: PaintedLines
): () => void {
  const toRange = (span: PaintedSpan) =>
    rangeAt(body, span.startOffset, span.endOffset)
  const selection = window.getSelection()
  const selecting =
    selection !== null &&
    !selection.isCollapsed &&
    body.contains(selection.anchorNode)
  // What is drawn as marks now: tipped lines always; while a selection is
  // live, nothing else (the chosen and kept lines are highlights then).
  const marked: { span: PaintedSpan; make: 'tipped' | (() => HTMLElement) }[] =
    lines.tipped.map((span) => ({ span, make: 'tipped' as const }))
  if (!selecting) {
    for (const span of lines.kept)
      marked.push({ span, make: passageMark('kept') })
    if (lines.chosen)
      marked.push({ span: lines.chosen, make: passageMark('chosen') })
    if (lines.cursor)
      marked.push({
        span: lines.cursor,
        make: () => element('mark', 'qt-read__cursor'),
      })
  }
  // One split at every edge, one read of the text, then the marks: the
  // paint costs one walk of the body, whatever the number of lines.
  splitTextAt(
    body,
    marked.flatMap(({ span }) => [span.startOffset, span.endOffset])
  )
  const nodes = wholeNodesOf(
    body,
    marked.map(({ span }) => span)
  )
  const added: HTMLElement[] = []
  marked.forEach(({ make }, i) => {
    added.push(
      ...(make === 'tipped'
        ? markTipped(nodes[i]!)
        : wrapNodes(nodes[i]!, make))
    )
  })
  const api = registry()
  if (selecting) {
    if (api) {
      api.highlights.set(KEPT, new api.Highlight(...lines.kept.map(toRange)))
      if (lines.chosen)
        api.highlights.set(CHOSEN, new api.Highlight(toRange(lines.chosen)))
    }
    return () => {
      api?.highlights.delete(CHOSEN)
      api?.highlights.delete(KEPT)
      unwrap(added.reverse())
    }
  }
  return () => unwrap(added.reverse())
}

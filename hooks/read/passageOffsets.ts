/**
 * Text offsets in the server-rendered article body. An offset counts the
 * characters of the body's text nodes in document order, with nothing
 * between blocks: the same count as the editor's document (`HighlightConverter
 * .getTextOffset`), so a passage chosen here is stored as a highlight is.
 * Image captions are an attribute in the document, not text, so they are
 * skipped.
 */
import { sentenceSpans, snapToSentences } from './sentences'

/** Rendered text that is not part of the document's text. */
export const SKIP_SELECTOR = 'figcaption, [data-read-skip]'

/** Blocks a reader can choose a line in. Headings and code are not lines. */
export const LINE_BLOCK_SELECTOR = 'p, li'

/**
 * Every block that holds its own text: a line block, or a heading or code
 * block, which are not lines. Text belongs to the nearest of them, so a
 * heading or code block inside a list item is its own block, as it is in
 * the document, and never part of the item's line.
 */
export const TEXT_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, pre'

export type Passage = {
  text: string
  startOffset: number
  endOffset: number
  /** Kept for the highlight row's shape; the offsets are what count. */
  startContainerPath: string
  endContainerPath: string
}

export function isSkippedText(node: Node, root: Element): boolean {
  const element =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  const skip = element?.closest(SKIP_SELECTOR)
  return Boolean(skip && root.contains(skip))
}

/**
 * The body's text, indexed once per version of the body: its text nodes in
 * document order (skipped ones left out), where each starts, and each
 * node's place. Every offset question below reads this instead of walking
 * the body again, so line work grows with the text, not with its square.
 */
type TextIndex = {
  nodes: Text[]
  /** `starts[i]`: the offset where `nodes[i]` begins. */
  starts: number[]
  total: number
  at: Map<Node, number>
  /** Changes whenever the body does: for results kept per version. */
  version: number
}

const indexes = new WeakMap<
  Element,
  { index: TextIndex; watch: MutationObserver | null; stale: boolean }
>()
let versions = 0

let builds = 0
/** How many times the text index was built (tests count work with it). */
export function textIndexBuilds(): number {
  return builds
}

function buildIndex(root: Element): TextIndex {
  builds++
  // Skipped subtrees are rejected whole, so no text node asks its ancestors.
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) =>
        node.nodeType === Node.ELEMENT_NODE &&
        (node as Element).matches(SKIP_SELECTOR)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    }
  )
  const nodes: Text[] = []
  const starts: number[] = []
  const at = new Map<Node, number>()
  let total = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType !== Node.TEXT_NODE) continue
    at.set(node, nodes.length)
    nodes.push(node as Text)
    starts.push(total)
    total += (node as Text).length
  }
  return { nodes, starts, total, at, version: ++versions }
}

function textIndex(root: Element): TextIndex {
  const kept = indexes.get(root)
  // A change to the body (a mark drawn, text split) makes the index stale:
  // the watcher says so when its records are delivered, and a change made
  // in this same task is still in its queue, read now.
  if (kept?.watch && !kept.stale && kept.watch.takeRecords().length === 0)
    return kept.index
  const index = buildIndex(root)
  if (kept?.watch) {
    kept.watch.takeRecords()
    kept.index = index
    kept.stale = false
    return index
  }
  const entry: {
    index: TextIndex
    watch: MutationObserver | null
    stale: boolean
  } = { index, watch: null, stale: false }
  if (typeof MutationObserver !== 'undefined') {
    entry.watch = new MutationObserver(() => {
      entry.stale = true
    })
    entry.watch.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-read-skip'],
    })
  }
  indexes.set(root, entry)
  return index
}

/** The last node whose start is at or before `offset` (0 when none). */
function nodeAtOrBefore(index: TextIndex, offset: number): number {
  let low = 0
  let high = index.nodes.length - 1
  let found = 0
  while (low <= high) {
    const mid = (low + high) >> 1
    if (index.starts[mid]! <= offset) {
      found = mid
      low = mid + 1
    } else high = mid - 1
  }
  return found
}

/** The body's text nodes in document order, without skipped ones. */
export function textNodes(root: Element): Text[] {
  return textIndex(root).nodes
}

/**
 * Splits the body's text nodes so every offset in `offsets` falls between
 * two nodes. From the last offset back, so each earlier offset is still in
 * the node the index names for it. One index read, whatever the count.
 */
export function splitTextAt(root: Element, offsets: Iterable<number>) {
  const index = textIndex(root)
  const sorted = [...new Set(offsets)]
    .filter((at) => at > 0 && at < index.total)
    .sort((a, b) => b - a)
  for (const at of sorted) {
    const i = nodeAtOrBefore(index, at)
    const node = index.nodes[i]!
    const inside = at - index.starts[i]!
    if (inside > 0 && inside < node.length) node.splitText(inside)
  }
}

/**
 * The whole text nodes inside `[start, end)` of each span, read from one
 * index: after `splitTextAt` at the spans' edges, each span is a run of
 * whole nodes. Moving those nodes into marks changes neither their text
 * nor what they are, so every list stays true while all are wrapped.
 */
export function wholeNodesOf(
  root: Element,
  spans: readonly { startOffset: number; endOffset: number }[]
): Text[][] {
  const index = textIndex(root)
  return spans.map(({ startOffset, endOffset }) => {
    const out: Text[] = []
    if (endOffset <= startOffset) return out
    for (
      let i = nodeAtOrBefore(index, Math.max(0, startOffset));
      i < index.nodes.length && index.starts[i]! < endOffset;
      i++
    ) {
      const node = index.nodes[i]!
      const start = index.starts[i]!
      if (start >= startOffset && start + node.length <= endOffset)
        out.push(node)
    }
    return out
  })
}

/** The text offset of a DOM boundary point inside `root`, or null. */
export function offsetOf(
  root: Element,
  node: Node,
  offset: number
): number | null {
  if (!root.contains(node)) return null
  const index = textIndex(root)
  const place = index.at.get(node)
  if (place !== undefined) return index.starts[place]! + offset
  // A point between nodes: the text before it.
  const range = root.ownerDocument.createRange()
  range.setStart(root, 0)
  range.setEnd(node, offset)
  let low = 0
  let high = index.nodes.length - 1
  let before = 0
  while (low <= high) {
    const mid = (low + high) >> 1
    const text = index.nodes[mid]!
    // Wholly before the point: the range holds its end.
    if (range.comparePoint(text, text.length) <= 0) {
      before = index.starts[mid]! + text.length
      low = mid + 1
    } else high = mid - 1
  }
  return before
}

/** A DOM range over `[start, end)` of the body's text, or null. */
export function rangeAt(root: Element, start: number, end: number): Range {
  const range = root.ownerDocument.createRange()
  const index = textIndex(root)
  const { nodes, starts, total } = index
  const last = nodes.at(-1)
  // Past the end of the text: a collapsed range at its end, inside `root`,
  // never one that starts at the document (its default start).
  if (!last || start >= total) {
    if (last) range.setStart(last, last.length)
    else range.setStart(root, root.childNodes.length)
    range.collapse(true)
    return range
  }
  // A boundary between two nodes starts in the later one and ends in the
  // earlier one, so the range holds no empty edge.
  let first = nodeAtOrBefore(index, Math.max(0, start))
  while (
    first < nodes.length - 1 &&
    starts[first]! + nodes[first]!.length <= start
  )
    first++
  range.setStart(nodes[first]!, Math.max(0, start - starts[first]!))
  if (end >= total) {
    range.setEnd(last, last.length)
    return range
  }
  let lastAt = nodeAtOrBefore(index, end)
  while (lastAt > first && starts[lastAt]! >= end) lastAt--
  range.setEnd(nodes[lastAt]!, end - starts[lastAt]!)
  return range
}

/** The choosable block (paragraph or list item) around a node, if any. */
export function lineBlockOf(root: Element, node: Node): HTMLElement | null {
  const element =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  // The nearest block holding text: a paragraph inside a list item is the
  // block; a heading or code block, wherever it sits, is no line.
  const block = element?.closest<HTMLElement>(TEXT_BLOCK_SELECTOR)
  if (!block || !root.contains(block) || isSkippedText(block, root)) return null
  if (!block.matches(LINE_BLOCK_SELECTOR)) return null
  return block
}

/** A block's own text and where it starts in the body. */
export function blockText(
  root: Element,
  block: Element
): { start: number; text: string; gaps: number[] } {
  // Text of another block inside this one (a paragraph, heading or code
  // block in a list item) is that block's, not this one's. Checked only for
  // a block that holds blocks: a paragraph never does.
  const holdsBlocks = block.querySelector(TEXT_BLOCK_SELECTOR) !== null
  const own = (node: Node) =>
    !holdsBlocks || node.parentElement?.closest(TEXT_BLOCK_SELECTOR) === block
  // Where the block starts: its first indexed text node's offset.
  const index = textIndex(root)
  let start = index.total
  const inBlock = root.ownerDocument.createTreeWalker(
    block,
    NodeFilter.SHOW_TEXT
  )
  for (let node = inBlock.nextNode(); node; node = inBlock.nextNode()) {
    if (!own(node)) continue
    const place = index.at.get(node)
    if (place !== undefined) {
      start = index.starts[place]!
      break
    }
  }
  // The block's text, and the offsets where a hard break or an inline image
  // sits between two of its text nodes: the sentence rule reads each as a
  // space, as it does in the document.
  let text = ''
  const gaps: number[] = []
  let pendingGap = false
  const walker = root.ownerDocument.createTreeWalker(
    block,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT
  )
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = (node as Element).tagName
      if (tag === 'BR' || tag === 'IMG') pendingGap = true
      continue
    }
    if (isSkippedText(node, root) || !(node as Text).length) continue
    if (!own(node)) continue
    if (pendingGap && text) gaps.push(text.length)
    pendingGap = false
    text += (node as Text).data
  }
  return { start, text, gaps }
}

/** Whether a hard break or an inline image sits between two text nodes. */
function breakBetween(block: Element, before: Node, after: Node): boolean {
  for (const mark of block.querySelectorAll('br, img'))
    if (
      before.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING &&
      after.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_PRECEDING
    )
      return true
  return false
}

/**
 * The words of `[start, end)` as the sentence rule writes a passage's text
 * (`passageText` of the shared rule): one space at each hard break or
 * inline image inside a block, and one space between blocks.
 */
/**
 * The lines whose stored text the body still reads at their offsets: after
 * an edit, a stored line can name other words, or lie past the end.
 */
export function linesStillRead<
  T extends { startOffset: number; endOffset: number; text: string },
>(root: Element, lines: readonly T[]): T[] {
  return lines.filter(
    (line) => textBetween(root, line.startOffset, line.endOffset) === line.text
  )
}

export function textBetween(root: Element, start: number, end: number): string {
  const index = textIndex(root)
  let out = ''
  let lastBlock: Element | null = null
  let lastNode: Node | null = null
  // From the node at `start`, not from the top of the body.
  const from = nodeAtOrBefore(index, Math.max(0, start))
  let seen = index.starts[from] ?? 0
  for (let i = from; i < index.nodes.length; i++) {
    const node = index.nodes[i]!
    const next = seen + node.length
    if (next > start && seen < end) {
      const block =
        node.parentElement?.closest('p, li, h1, h2, h3, h4, blockquote, pre') ??
        null
      if (out && lastBlock && block !== lastBlock) out += ' '
      else if (out && block && lastNode && breakBetween(block, lastNode, node))
        out += ' '
      out += node.data.slice(
        Math.max(0, start - seen),
        Math.min(node.length, end - seen)
      )
      lastBlock = block
      lastNode = node
    }
    seen = next
    if (seen >= end) break
  }
  return out
}

type Point = { node: Node; offset: number }

/**
 * The passage a tap at `from`, or a selection from `from` to `to`, chooses:
 * snapped to whole sentences, within paragraphs and list items. Null when
 * the point is not in a line (a heading, a caption, code, the margin).
 */
export function choosePassage(
  root: Element,
  from: Point,
  to: Point = from
): Passage | null {
  const startBlock = lineBlockOf(root, from.node)
  const endBlock = lineBlockOf(root, to.node)
  const startAt = offsetOf(root, from.node, from.offset)
  const endAt = offsetOf(root, to.node, to.offset)
  if (startAt === null || endAt === null) return null
  // A selection that begins or ends outside a line keeps the line it has.
  const first = startBlock ?? endBlock
  const last = endBlock ?? startBlock
  if (!first || !last) return null
  const a = blockText(root, first)
  const b = last === first ? a : blockText(root, last)
  const collapsed = startAt === endAt
  const startSnap = collapsed
    ? snapToSentences(a.text, startAt - a.start, undefined, a.gaps)
    : snapToSentences(
        a.text,
        Math.max(0, Math.min(startAt - a.start, a.text.length)),
        first === last
          ? Math.min(endAt - a.start, a.text.length)
          : a.text.length,
        a.gaps
      )
  const endSnap =
    collapsed || last === first
      ? startSnap
      : snapToSentences(
          b.text,
          0,
          Math.max(1, Math.min(endAt - b.start, b.text.length)),
          b.gaps
        )
  if (!startSnap || !endSnap) return null
  const startOffset = a.start + startSnap.start
  const endOffset = b.start + endSnap.end
  if (endOffset <= startOffset) return null
  return {
    text: textBetween(root, startOffset, endOffset),
    startOffset,
    endOffset,
    startContainerPath: `text.${startOffset}`,
    endContainerPath: `text.${endOffset}`,
  }
}

/**
 * The sentence at a line `y` px down the viewport: the first sentence of a
 * paragraph or list item whose last line is at or below it. Empty when no
 * line is there.
 */
export function sentenceAtLine(
  root: Element,
  y: number
): { text: string; startOffset: number } | null {
  const seen = new Set<Element>()
  for (const node of textNodes(root)) {
    const block = lineBlockOf(root, node)
    if (!block || seen.has(block)) continue
    seen.add(block)
    if (block.getBoundingClientRect().bottom < y) continue
    const { start, text, gaps } = blockText(root, block)
    for (const span of sentenceSpans(text, gaps)) {
      const rect = rangeAt(
        root,
        start + span.start,
        start + span.end
      ).getBoundingClientRect()
      if (rect.bottom >= y)
        return {
          text: span.text,
          startOffset: start + span.start,
        }
    }
  }
  return null
}

/**
 * Every sentence a reader can choose, in reading order: the sentences of
 * each paragraph and list item, as passages. The keyboard walks this list.
 */
export function lineSentences(root: Element): Passage[] {
  // Once per version of the body: the keyboard asks on every key.
  const version = textIndex(root).version
  const kept = sentencesKept.get(root)
  if (kept?.version === version) return kept.sentences
  const out: Passage[] = []
  const seen = new Set<Element>()
  for (const node of textNodes(root)) {
    const block = lineBlockOf(root, node)
    if (!block || seen.has(block)) continue
    seen.add(block)
    const { start, text, gaps } = blockText(root, block)
    for (const span of sentenceSpans(text, gaps)) {
      const startOffset = start + span.start
      const endOffset = start + span.end
      out.push({
        text: span.text,
        startOffset,
        endOffset,
        startContainerPath: `text.${startOffset}`,
        endContainerPath: `text.${endOffset}`,
      })
    }
  }
  sentencesKept.set(root, { version, sentences: out })
  return out
}

const sentencesKept = new WeakMap<
  Element,
  { version: number; sentences: Passage[] }
>()

/** The caret under a point, in engines with either API. */
export function caretAt(doc: Document, x: number, y: number): Point | null {
  const withPosition = doc as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { offsetNode: Node; offset: number } | null
  }
  if (withPosition.caretPositionFromPoint) {
    const position = withPosition.caretPositionFromPoint(x, y)
    return position
      ? { node: position.offsetNode, offset: position.offset }
      : null
  }
  const range = doc.caretRangeFromPoint?.(x, y)
  return range
    ? { node: range.startContainer, offset: range.startOffset }
    : null
}

/**
 * Where a passage sits, for the margin tick: the top and height of its
 * lines relative to `frame`. From the legacy popover's anchor
 * (`getRangeTopCenterAnchor`), measured against the article instead of the
 * viewport, so it scrolls with the text.
 */
export function passagePlacement(
  range: Range,
  frame: Element
): { top: number; height: number } | null {
  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 && rect.height > 0
  )
  if (rects.length === 0) return null
  const origin = frame.getBoundingClientRect()
  const top = Math.min(...rects.map((rect) => rect.top))
  const bottom = Math.max(...rects.map((rect) => rect.bottom))
  return { top: top - origin.top, height: bottom - top }
}

/**
 * The anchor of the sentence that starts at `startOffset`, `s-{p}-{k}`,
 * when its block is a body paragraph (its id is `s-{p}-0`); null for a
 * line in a list item or a nested paragraph, which have no anchor.
 */
export function anchorAt(root: Element, startOffset: number): string | null {
  const index = textIndex(root)
  const from = nodeAtOrBefore(index, Math.max(0, startOffset))
  let at = index.starts[from] ?? 0
  for (let i = from; i < index.nodes.length; i++) {
    const node = index.nodes[i]!
    if (startOffset < at + node.length) {
      const block = lineBlockOf(root, node)
      const match = block?.id.match(/^s-(\d+)-0$/)
      if (!block || !match) return null
      const { start, text, gaps } = blockText(root, block)
      const index = sentenceSpans(text, gaps).findIndex(
        (span) => start + span.start === startOffset
      )
      return index < 0 ? null : `s-${match[1]}-${index}`
    }
    at += node.length
  }
  return null
}

/**
 * Marks one sentence of Read it's text with the system's passage mark
 * (`mark.qt-mark[data-state]`), splitting text nodes where it starts and
 * ends, and removes earlier marks of that state first. The text itself is
 * never changed, so offsets stay the reader's.
 */
import { rangeAt } from '@/hooks/read/passageOffsets'

export type SentenceMark = 'share-line' | 'chosen'

export function clearMarks(root: Element, state: SentenceMark) {
  for (const mark of root.querySelectorAll(
    `mark.qt-mark[data-state="${state}"]`
  )) {
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
    parent.removeChild(mark)
    parent.normalize()
  }
}

export function markSentence(
  root: Element,
  start: number,
  end: number,
  state: SentenceMark
): HTMLElement | null {
  clearMarks(root, state)
  if (end <= start) return null
  const range = rangeAt(root, start, end)
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(
    range.commonAncestorContainer,
    NodeFilter.SHOW_TEXT
  )
  const texts: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (range.intersectsNode(node)) texts.push(node as Text)
  if (range.commonAncestorContainer.nodeType === Node.TEXT_NODE)
    texts.push(range.commonAncestorContainer as Text)
  let first: HTMLElement | null = null
  for (const text of texts) {
    let piece = text
    const from = text === range.startContainer ? range.startOffset : 0
    const to = text === range.endContainer ? range.endOffset : text.length
    if (to <= from) continue
    if (from > 0) piece = piece.splitText(from)
    if (to - from < piece.length) piece.splitText(to - from)
    const mark = doc.createElement('mark')
    mark.className = 'qt-mark'
    mark.dataset.state = state
    piece.parentNode!.insertBefore(mark, piece)
    mark.appendChild(piece)
    first ??= mark
  }
  return first
}

/**
 * The sentence a tap at text offset `offset` chooses: the one it falls in,
 * or, for a tap after a sentence's last character (the space at the end of
 * a paragraph's last line), the sentence that ends there.
 */
export function sentenceAt<
  S extends { startOffset: number; endOffset: number },
>(sentences: readonly S[], offset: number): S | undefined {
  return (
    sentences.find((s) => offset >= s.startOffset && offset < s.endOffset) ??
    sentences.find((s) => offset === s.endOffset)
  )
}

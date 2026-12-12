import {
  blockText,
  isSkippedText,
  lineBlockOf,
  offsetOf,
  type Passage,
} from './passageOffsets'

// The same limit as the tip preparation and Keep paths, in UTF-16 units.
const MAX_SELECTED_TEXT = 5_000
const words =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('und', { granularity: 'word' })
    : null

/** Snap a native range out to words within one continuous line block. */
export function selectedPassage(root: Element, range: Range): Passage | null {
  const from = range.startContainer
  const to = range.endContainer
  const block = lineBlockOf(root, from)
  if (!block || block !== lineBlockOf(root, to)) return null
  if (isSkippedText(from, root) || isSkippedText(to, root)) return null
  const startAt = offsetOf(root, from, range.startOffset)
  const endAt = offsetOf(root, to, range.endOffset)
  if (startAt === null || endAt === null || endAt <= startAt) return null
  if (endAt - startAt > MAX_SELECTED_TEXT) return null

  const { start, text, gaps } = blockText(root, block)
  let left = startAt - start
  let right = endAt - start
  if (left < 0 || right > text.length) return null
  const raw = text.slice(left, right)
  if (!raw.trim()) return null
  left += raw.length - raw.trimStart().length
  right -= raw.length - raw.trimEnd().length

  // A hard break has no text offset of its own. Treat its sides as two
  // word runs so neither snapping nor the payment crosses the break.
  if (gaps.some((gap) => left < gap && gap < right)) return null
  const runStart = gaps.findLast((gap) => gap <= left) ?? 0
  const runEnd = gaps.find((gap) => gap >= right) ?? text.length
  const run = text.slice(runStart, runEnd)
  const segments = words?.segment(run)
  if (segments) {
    const first = segments.containing(left - runStart)
    const last = segments.containing(right - runStart - 1)
    if (first) left = runStart + first.index
    if (last) right = runStart + last.index + last.segment.length
  } else {
    // Older engines still expand words written with combining marks and
    // apostrophes, without cutting at inline formatting boundaries.
    for (const word of run.matchAll(
      /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu
    )) {
      const at = runStart + word.index
      const end = at + word[0].length
      if (at < left && left < end) left = at
      if (at < right && right < end) right = end
      if (at >= right) break
    }
  }
  if (right - left > MAX_SELECTED_TEXT) return null
  const startOffset = start + left
  const endOffset = start + right
  return {
    text: text.slice(left, right),
    startOffset,
    endOffset,
    startContainerPath: `text.${startOffset}`,
    endContainerPath: `text.${endOffset}`,
  }
}

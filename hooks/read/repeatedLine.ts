import {
  findPassage,
  sentencesOf,
  type CanonicalText,
} from '@/lib/passages/sentences'
import { blockText, TEXT_BLOCK_SELECTOR, textNodes } from './passageOffsets'

/**
 * Whether a line's words stand more than once in the text on this page, as
 * whole sentences: in a paragraph, a list item, a heading or a code block, as
 * the server counts them. The words alone then do not say which copy a reader
 * chose.
 */
export function isRepeatedLine(root: Element, words: string): boolean {
  const canonical: CanonicalText = { text: '', blocks: [] }
  const seen = new Set<Element>()
  for (const node of textNodes(root)) {
    const block = node.parentElement?.closest(TEXT_BLOCK_SELECTOR)
    if (!block || seen.has(block)) continue
    seen.add(block)
    const { text, gaps } = blockText(root, block)
    const start = canonical.text.length
    canonical.text += text
    canonical.blocks.push({
      start,
      end: canonical.text.length,
      gaps: gaps.map((at) => start + at),
    })
  }
  return findPassage(sentencesOf(canonical), words, 2).length > 1
}
